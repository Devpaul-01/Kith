const v = require('../../../src/validators/participant-target.validator');
const { targetContext, targetParameters, targetAfterState, rpcResult, rpcNewTarget, rpcPrevious, storedTarget,
  CONTAINER_ID, PARTICIPANT_ID, TARGET_ID } = require('../../helpers/agent-participant-target');

const OTHER = '44444444-4444-4444-8444-444444444444';
const params = (selection, args) => v.targetSetParametersFromArgs(selection, args);

describe('targetSetArgumentsSchema', () => {
  it('requires an amount and accepts an optional or null due date', () => {
    expect(v.targetSetArgumentsSchema.safeParse({}).success).toBe(false);
    expect(v.targetSetArgumentsSchema.parse({ amount: 10 })).toEqual({ amount: 10 });
    expect(v.targetSetArgumentsSchema.parse({ amount: 10.25, due_date: null })).toEqual({ amount: 10.25, due_date: null });
    expect(v.targetSetArgumentsSchema.parse({ amount: 10, due_date: '2027-02-28' })).toEqual({ amount: 10, due_date: '2027-02-28' });
  });
  it.each([
    [{ amount: 0 }], [{ amount: -5 }], [{ amount: 10.005 }], [{ amount: 1e14 }], [{ amount: '10' }], [{ amount: NaN }], [{ amount: Infinity }],
    [{ amount: 10, currency: 'USD' }], [{ amount: 10, target_currency: 'NGN' }], [{ amount: 10, set_by: PARTICIPANT_ID }],
    [{ amount: 10, container_id: CONTAINER_ID }], [{ amount: 10, due_date: '2027-13-01' }], [{ amount: 10, due_date: 'tomorrow' }],
    [{ amount: 10, due_date: '2027-02-30' }], [null], [[]],
  ])('rejects unsupported or invalid input %j', (args) => {
    expect(v.targetSetArgumentsSchema.safeParse(args).success).toBe(false);
  });
  it('accepts the two-decimal maximum', () => {
    expect(v.targetSetArgumentsSchema.safeParse({ amount: 9999999999999.99 }).success).toBe(true);
    expect(v.targetSetArgumentsSchema.safeParse({ amount: 0.01 }).success).toBe(true);
  });
});

describe('targetSetSelectionSchema', () => {
  it('lowercases both ids and rejects extras or omissions', () => {
    expect(v.targetSetSelectionSchema.parse({ container_id: CONTAINER_ID.toUpperCase(), participant_id: PARTICIPANT_ID.toUpperCase() }))
      .toEqual({ container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID });
    for (const bad of [{ container_id: CONTAINER_ID }, { participant_id: PARTICIPANT_ID }, { container_id: 'x', participant_id: PARTICIPANT_ID },
      { container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, member_id: OTHER }]) {
      expect(v.targetSetSelectionSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('targetSetContextSchema', () => {
  it('accepts the exact snapshot and none/recurring variants', () => {
    expect(v.targetSetContextSchema.parse(targetContext())).toEqual(targetContext());
    expect(v.targetSetContextSchema.safeParse(targetContext({}, {}, null)).success).toBe(true);
    expect(v.targetSetContextSchema.safeParse(targetContext({ container_type: 'recurring', generated_cycle_target_count: 3 })).success).toBe(true);
  });
  it.each([
    ['a non-admin', { member_role: 'member' }], ['an inactive container', { container_status: 'archived' }],
    ['money tracking off', { enable_money: false }], ['an unsupported base currency', { workspace_base_currency: 'XXX' }],
    ['a negative cycle count', { generated_cycle_target_count: -1 }], ['an extra key', { extra: 1 }], ['a bad container type', { container_type: 'other' }],
  ])('rejects %s', (_label, changes) => {
    expect(v.targetSetContextSchema.safeParse(targetContext(changes)).success).toBe(false);
  });
  it('rejects a participant without money tracking and malformed stored targets', () => {
    expect(v.targetSetContextSchema.safeParse(targetContext({}, { money_enabled: false })).success).toBe(false);
    for (const bad of [{ target_amount: 0 }, { target_amount: '5' }, { target_currency: '' }, { due_date: 'x' }, { target_id: 'x' }, { extra: 1 }]) {
      expect(v.targetSetContextSchema.safeParse(targetContext({}, {}, storedTarget(bad))).success).toBe(false);
    }
  });
  it('allows a stored foreign-currency or legacy-precision target to be reviewed', () => {
    expect(v.targetSetContextSchema.safeParse(targetContext({}, {}, storedTarget({ target_currency: 'USD', target_amount: 12.345 }))).success).toBe(true);
  });
});

describe('targetSetParametersFromArgs', () => {
  it('derives the currency from the workspace and defaults the due date to null', () => {
    expect(params(targetContext(), { amount: 7500.5 })).toEqual(targetParameters({ due_date: null }));
    expect(params(targetContext({ workspace_base_currency: 'GBP' }), { amount: 9, due_date: '2027-01-31' }))
      .toEqual(targetParameters({ target_amount: 9, target_currency: 'GBP' }));
  });
  it('canonicalises key order', () => {
    expect(Object.keys(params(targetContext(), { due_date: '2027-01-31', amount: 1 })))
      .toEqual(['container_id', 'participant_id', 'target_amount', 'target_currency', 'due_date']);
  });
  it('rejects a no-op that exactly matches the stored target', () => {
    expect(() => params(targetContext(), { amount: 5000, due_date: '2026-12-31' })).toThrow('already has exactly this target');
    expect(() => params(targetContext(), { amount: 5000 })).not.toThrow(); // due date differs (null vs stored)
    expect(() => params(targetContext({}, {}, storedTarget({ target_currency: 'USD' })), { amount: 5000, due_date: '2026-12-31' })).not.toThrow();
  });
  it('rejects invalid arguments and never accepts a model-supplied currency', () => {
    expect(() => params(targetContext(), { amount: 5, currency: 'USD' })).toThrow();
    expect(() => params(targetContext(), {})).toThrow();
    expect(() => params({ ...targetContext(), extra: 1 }, { amount: 5 })).toThrow();
  });
});

describe('targetSetAfter', () => {
  it('shows the stored previous target, the new base-currency target and what stays untouched', () => {
    expect(v.targetSetAfter(targetContext(), targetParameters())).toEqual(targetAfterState());
  });
  it('reports no previous target and the recurring scope with the exact existing cycle-target count', () => {
    expect(v.targetSetAfter(targetContext({ container_type: 'recurring', generated_cycle_target_count: 4 }, {}, null), targetParameters()))
      .toEqual(targetAfterState({ previous_target: null, scope: 'recurring_base_target', existing_cycle_targets_unchanged: 4 }));
  });
  it('keeps a stored foreign-currency previous target exactly as stored without converting it', () => {
    const after = v.targetSetAfter(targetContext({}, {}, storedTarget({ target_currency: 'USD', target_amount: 12.5 })), targetParameters());
    expect(after.previous_target).toEqual({ target_id: TARGET_ID, target_amount: 12.5, target_currency: 'USD', due_date: '2026-12-31' });
    expect(after.target_currency).toBe('NGN');
  });
  it.each([
    ['a different container', { container_id: OTHER }], ['a different participant', { participant_id: OTHER }],
    ['a foreign currency', { target_currency: 'USD' }], ['a no-op', { target_amount: 5000, due_date: '2026-12-31' }],
  ])('rejects %s', (_label, changes) => {
    expect(() => v.targetSetAfter(targetContext(), targetParameters(changes))).toThrow();
  });
});

describe('assertTargetDueDateNotPast', () => {
  const now = new Date('2026-11-15T23:59:00.000Z');
  it('accepts none, today and the future and rejects the past by UTC date', () => {
    expect(() => v.assertTargetDueDateNotPast(null, now)).not.toThrow();
    expect(() => v.assertTargetDueDateNotPast('2026-11-15', now)).not.toThrow();
    expect(() => v.assertTargetDueDateNotPast('2027-01-01', now)).not.toThrow();
    expect(() => v.assertTargetDueDateNotPast('2026-11-14', now)).toThrow('past');
  });
  it('is not part of the stored-record parameter rules, so aged cards still re-parse', () => {
    expect(v.targetSetParametersSchema.safeParse(targetParameters({ due_date: '2020-01-01' })).success).toBe(true);
    expect(() => v.targetSetAfter(targetContext(), targetParameters({ due_date: '2020-01-01' }))).not.toThrow();
  });
});

describe('targetSetResultFromRpc', () => {
  const certify = (rpc = rpcResult(), selection = targetContext(), parameters = targetParameters()) => v.targetSetResultFromRpc(selection, parameters, rpc);
  it('certifies the exact reviewed change and equals the card', () => {
    expect(certify()).toEqual(targetAfterState());
    expect(v.targetSetResultMatches({ after: targetAfterState() }, certify())).toBe(true);
  });
  it('certifies a first target when no previous row was reviewed or superseded', () => {
    expect(certify(rpcResult({ previous_target: null }), targetContext({}, {}, null)))
      .toEqual(targetAfterState({ previous_target: null }));
  });
  it('drops unreviewed row fields so the receipt never carries them', () => {
    const result = certify(rpcResult({ new_target: rpcNewTarget({ secret: 'PRIVATE' }), extra: 'PRIVATE' }));
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });
  it.each([
    ['a different participant', { new_target: rpcNewTarget({ container_participant_id: OTHER }) }],
    ['a different container', { new_target: rpcNewTarget({ container_id: OTHER }) }],
    ['a different member', { new_target: rpcNewTarget({ workspace_member_id: OTHER }) }],
    ['a different author', { new_target: rpcNewTarget({ set_by: OTHER }) }],
    ['a different amount', { new_target: rpcNewTarget({ target_amount: 7500 }) }],
    ['a different currency', { new_target: rpcNewTarget({ target_currency: 'USD' }) }],
    ['a different due date', { new_target: rpcNewTarget({ due_date: null }) }],
    ['a cycle target row', { new_target: rpcNewTarget({ cycle_id: OTHER }) }],
    ['a non-current row', { new_target: rpcNewTarget({ is_current: false }) }],
    ['a superseded row that was not reviewed', { previous_target: rpcPrevious({ id: OTHER }) }],
    ['a superseded row with another amount', { previous_target: rpcPrevious({ target_amount: 6000 }) }],
    ['a superseded row with another currency', { previous_target: rpcPrevious({ target_currency: 'USD' }) }],
    ['a superseded row with another due date', { previous_target: rpcPrevious({ due_date: null }) }],
    ['a superseded row of another participant', { previous_target: rpcPrevious({ container_participant_id: OTHER }) }],
    ['no superseded row when one was reviewed', { previous_target: null }],
    ['a missing new row', { new_target: undefined }],
  ])('rejects %s', (_label, changes) => {
    expect(() => certify(rpcResult(changes))).toThrow();
  });
  it('rejects a superseded row when none was reviewed', () => {
    expect(() => certify(rpcResult(), targetContext({}, {}, null))).toThrow('superseded');
  });
  it('rejects malformed answers', () => {
    for (const bad of [null, undefined, 'x', [], {}, { new_target: null }]) {
      expect(() => v.targetSetResultFromRpc(targetContext(), targetParameters(), bad)).toThrow();
    }
  });
});

describe('targetSetResultMatches', () => {
  it('requires an exact, strict, ordered match with the card', () => {
    const proposal = { after: targetAfterState() };
    expect(v.targetSetResultMatches(proposal, targetAfterState())).toBe(true);
    expect(v.targetSetResultMatches(proposal, targetAfterState({ target_amount: 1 }))).toBe(false);
    expect(v.targetSetResultMatches(proposal, { ...targetAfterState(), extra: 1 })).toBe(false);
    expect(v.targetSetResultMatches(proposal, null)).toBe(false);
  });
});
