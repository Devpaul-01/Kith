const v = require('../../../src/validators/cycle-override.validator');
const h = require('../../helpers/agent-cycle-override');

const OTHER = '44444444-4444-4444-8444-444444444444';
const params = (selection, args) => v.cycleOverrideParametersFromArgs(selection, args);
const poolArgs = { override_type: 'pause_pool', reason: h.REASON };
const skipArgs = { override_type: 'skip_member', reason: h.REASON };
const adjustArgs = { override_type: 'adjust_target', amount: 7500.5, reason: h.REASON };

describe('cycleOverrideArgumentsSchema', () => {
  it('accepts the three valid shapes and trims the reason', () => {
    expect(v.cycleOverrideArgumentsSchema.parse(poolArgs)).toEqual(poolArgs);
    expect(v.cycleOverrideArgumentsSchema.parse(skipArgs)).toEqual(skipArgs);
    expect(v.cycleOverrideArgumentsSchema.parse(adjustArgs)).toEqual(adjustArgs);
    expect(v.cycleOverrideArgumentsSchema.parse({ ...poolArgs, reason: '  on holiday  ' }).reason).toBe('on holiday');
  });
  it.each([
    [{}], [null], [[]], [{ override_type: 'pause_pool' }], [{ reason: 'x' }],
    [{ ...poolArgs, reason: '' }], [{ ...poolArgs, reason: '   ' }], [{ ...poolArgs, reason: 'x'.repeat(501) }], [{ ...poolArgs, reason: 5 }],
    [{ ...poolArgs, reason: 'bad\u0000text' }], [{ ...poolArgs, reason: 'lone\uD800surrogate' }],
    [{ ...poolArgs, override_type: 'delete_cycle' }], [{ ...poolArgs, override_type: 'PAUSE_POOL' }],
    [{ ...adjustArgs, amount: undefined }], [{ ...skipArgs, amount: 10 }], [{ ...poolArgs, amount: 10 }],
    [{ ...adjustArgs, amount: 0 }], [{ ...adjustArgs, amount: -1 }], [{ ...adjustArgs, amount: 1.005 }], [{ ...adjustArgs, amount: '10' }],
    [{ ...adjustArgs, amount: NaN }], [{ ...adjustArgs, amount: Infinity }], [{ ...adjustArgs, amount: 1e14 }],
    [{ ...adjustArgs, currency: 'USD' }], [{ ...adjustArgs, new_currency: 'USD' }], [{ ...adjustArgs, member_id: h.MEMBER_ID }],
    [{ ...adjustArgs, participant_id: h.PARTICIPANT_ID }], [{ ...adjustArgs, cycle_id: h.CYCLE_ID }], [{ ...adjustArgs, container_id: h.CONTAINER_ID }],
    [{ ...adjustArgs, new_target: 5 }], [{ ...adjustArgs, created_by: OTHER }],
  ])('rejects invalid or model-controlled input %j', (args) => {
    expect(v.cycleOverrideArgumentsSchema.safeParse(args).success).toBe(false);
  });
  it('accepts the reason and amount limits', () => {
    expect(v.cycleOverrideArgumentsSchema.safeParse({ ...poolArgs, reason: 'x'.repeat(500) }).success).toBe(true);
    expect(v.cycleOverrideArgumentsSchema.safeParse({ ...adjustArgs, amount: 9999999999999.99 }).success).toBe(true);
    expect(v.cycleOverrideArgumentsSchema.safeParse({ ...adjustArgs, amount: 0.01 }).success).toBe(true);
  });
});

describe('cycleOverrideSelectionSchema', () => {
  it('lowercases ids, makes the participant optional and rejects extras or omissions', () => {
    expect(v.cycleOverrideSelectionSchema.parse({ container_id: h.CONTAINER_ID.toUpperCase(), cycle_id: h.CYCLE_ID.toUpperCase() }))
      .toEqual({ container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID });
    expect(v.cycleOverrideSelectionSchema.parse({ container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, participant_id: h.PARTICIPANT_ID.toUpperCase() }))
      .toEqual({ container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, participant_id: h.PARTICIPANT_ID });
    for (const bad of [{ container_id: h.CONTAINER_ID }, { cycle_id: h.CYCLE_ID }, { container_id: 'x', cycle_id: h.CYCLE_ID },
      { container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, participant_id: 'x' },
      { container_id: h.CONTAINER_ID, cycle_id: h.CYCLE_ID, member_id: OTHER }]) {
      expect(v.cycleOverrideSelectionSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('cycleOverrideContextSchema', () => {
  it('accepts the exact pool-wide and participant snapshots', () => {
    expect(v.cycleOverrideContextSchema.parse(h.overrideContext())).toEqual(h.overrideContext());
    expect(v.cycleOverrideContextSchema.parse(h.overrideContext({}, {}, null))).toEqual(h.overrideContext({}, {}, null));
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, { status: 'upcoming' })).success).toBe(true);
  });
  it.each([
    ['a non-admin', { member_role: 'member' }], ['an event container', { container_type: 'event' }], ['an archived container', { container_status: 'archived' }],
    ['an unsupported base currency', { workspace_base_currency: 'XXX' }], ['an extra key', { extra: 1 }],
  ])('rejects %s', (_label, changes) => {
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext(changes)).success).toBe(false);
  });
  it.each([
    [{ status: 'closed' }], [{ status: 'skipped' }], [{ paid_entry_count: -1 }], [{ paid_entry_count: 1.5 }], [{ cycle_number: 0 }],
    [{ cycle_start: 'x' }], [{ extra: 1 }],
  ])('rejects an invalid cycle %j', (cycle) => {
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, cycle)).success).toBe(false);
  });
  it('rejects participants without money tracking, without a current target or with malformed targets', () => {
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, {}, { money_enabled: false })).success).toBe(false);
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, {}, { current_target: null })).success).toBe(false);
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, {}, { paid_entry_count: -1 })).success).toBe(false);
    for (const bad of [{ target_amount: 0 }, { target_amount: '5' }, { target_currency: '' }, { due_date: 'x' }, { target_id: 'x' }, { extra: 1 }]) {
      expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, {}, { current_target: h.cycleTarget(bad) })).success).toBe(false);
    }
  });
  it('allows a stored foreign-currency or legacy-precision cycle target to be reviewed', () => {
    const legacy = { current_target: h.cycleTarget({ target_currency: 'USD', target_amount: 12.345 }) };
    expect(v.cycleOverrideContextSchema.safeParse(h.overrideContext({}, {}, legacy)).success).toBe(true);
  });
});

describe('cycleOverrideParametersFromArgs', () => {
  it('builds the three parameter shapes with the workspace currency and canonical key order', () => {
    expect(params(h.overrideContext({}, {}, null), poolArgs)).toEqual(h.pauseParameters());
    expect(params(h.overrideContext(), skipArgs)).toEqual(h.skipParameters());
    expect(params(h.overrideContext(), adjustArgs)).toEqual(h.adjustParameters());
    expect(params(h.overrideContext({ workspace_base_currency: 'GBP' }), adjustArgs)).toEqual(h.adjustParameters({ new_currency: 'GBP' }));
    expect(Object.keys(params(h.overrideContext(), adjustArgs))).toEqual(
      ['container_id', 'cycle_id', 'override_type', 'participant_id', 'new_target', 'new_currency', 'reason']);
  });
  it('requires pause_pool to be cycle-wide and member overrides to have a selected participant', () => {
    expect(() => params(h.overrideContext(), poolArgs)).toThrow('cycle-wide');
    expect(() => params(h.overrideContext({}, {}, null), skipArgs)).toThrow('participant selection');
    expect(() => params(h.overrideContext({}, {}, null), adjustArgs)).toThrow('participant selection');
  });
  it('rejects pausing a cycle that has paid entries and skipping a member who paid', () => {
    expect(() => params(h.overrideContext({}, { paid_entry_count: 1 }, null), poolArgs)).toThrow('cannot be paused');
    expect(() => params(h.overrideContext({}, {}, { paid_entry_count: 1 }), skipArgs)).toThrow('already paid');
    // other members' payments do not block a member-level override; this member's payments do not block an adjustment
    expect(() => params(h.overrideContext({}, { paid_entry_count: 4 }), skipArgs)).not.toThrow();
    expect(() => params(h.overrideContext({}, { paid_entry_count: 4 }, { paid_entry_count: 2 }), adjustArgs)).not.toThrow();
  });
  it('rejects an adjustment that equals the stored base-currency target but allows one that differs in currency', () => {
    expect(() => params(h.overrideContext(), { ...adjustArgs, amount: 5000 })).toThrow('exactly this target');
    const foreign = { current_target: h.cycleTarget({ target_currency: 'USD' }) };
    expect(() => params(h.overrideContext({}, {}, foreign), { ...adjustArgs, amount: 5000 })).not.toThrow();
  });
  it('throws business-rule errors for rule violations and validation errors for bad input', () => {
    expect(() => params(h.overrideContext({}, { paid_entry_count: 1 }, null), poolArgs)).toThrow(expect.objectContaining({ code: 'BUSINESS_RULE_VIOLATION' }));
    expect(() => params(h.overrideContext(), { ...adjustArgs, amount: 0 })).toThrow();
    expect(() => params({ ...h.overrideContext(), extra: 1 }, poolArgs)).toThrow();
  });
});

describe('cycleOverrideParametersSchema', () => {
  it('requires the member, amount and currency to match the override type', () => {
    for (const ok of [h.pauseParameters(), h.skipParameters(), h.adjustParameters()]) expect(v.cycleOverrideParametersSchema.safeParse(ok).success).toBe(true);
    for (const bad of [h.pauseParameters({ participant_id: h.PARTICIPANT_ID }), h.pauseParameters({ new_target: 1 }), h.pauseParameters({ new_currency: 'NGN' }),
      h.skipParameters({ participant_id: null }), h.skipParameters({ new_target: 1 }), h.skipParameters({ new_currency: 'NGN' }),
      h.adjustParameters({ participant_id: null }), h.adjustParameters({ new_target: null }), h.adjustParameters({ new_currency: null }),
      h.adjustParameters({ new_currency: 'XXX' }), h.adjustParameters({ new_target: 0 }), h.adjustParameters({ new_target: 1.005 }),
      h.adjustParameters({ reason: '' }), { ...h.adjustParameters(), extra: 1 }]) {
      expect(v.cycleOverrideParametersSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('cycleOverrideAfter', () => {
  it('states the exact effect for each override type', () => {
    expect(v.cycleOverrideAfter(h.overrideContext({}, {}, null), h.pauseParameters())).toEqual(h.pauseAfter());
    expect(v.cycleOverrideAfter(h.overrideContext(), h.skipParameters())).toEqual(h.skipAfter());
    expect(v.cycleOverrideAfter(h.overrideContext(), h.adjustParameters())).toEqual(h.adjustAfter());
  });
  it('keeps the previous due date, derives the status for upcoming cycles and shows a foreign previous target as stored', () => {
    const upcoming = h.overrideContext({}, { status: 'upcoming' }, { current_target: h.cycleTarget({ due_date: null, target_currency: 'USD', target_amount: 12.345 }) });
    expect(v.cycleOverrideAfter(upcoming, h.adjustParameters())).toMatchObject({ cycle_status_before: 'upcoming', cycle_status_after: 'upcoming',
      previous_target: { target_id: h.TARGET_ID, target_amount: 12.345, target_currency: 'USD', due_date: null },
      new_target: { target_amount: 7500.5, target_currency: 'NGN', due_date: null } });
    expect(v.cycleOverrideAfter(h.overrideContext({}, { status: 'upcoming' }, null), h.pauseParameters())).toMatchObject({
      cycle_status_before: 'upcoming', cycle_status_after: 'skipped' });
  });
  it('rejects mismatched targets, foreign currencies and rule violations', () => {
    expect(() => v.cycleOverrideAfter(h.overrideContext(), h.adjustParameters({ container_id: OTHER }))).toThrow();
    expect(() => v.cycleOverrideAfter(h.overrideContext(), h.adjustParameters({ cycle_id: OTHER }))).toThrow();
    expect(() => v.cycleOverrideAfter(h.overrideContext(), h.adjustParameters({ participant_id: OTHER }))).toThrow();
    expect(() => v.cycleOverrideAfter(h.overrideContext({}, {}, null), h.pauseParameters({ cycle_id: OTHER }))).toThrow();
    expect(() => v.cycleOverrideAfter(h.overrideContext(), h.adjustParameters({ new_currency: 'USD' }))).toThrow(expect.objectContaining({ code: 'BUSINESS_RULE_VIOLATION' }));
    expect(() => v.cycleOverrideAfter(h.overrideContext({}, { paid_entry_count: 1 }, null), h.pauseParameters())).toThrow();
    expect(() => v.cycleOverrideAfter(h.overrideContext({}, {}, { paid_entry_count: 1 }), h.skipParameters())).toThrow();
  });
});

describe('cycleOverrideResultFromRpc', () => {
  const certify = (reviewed, parameters, rpc) => v.cycleOverrideResultFromRpc(reviewed, parameters, rpc);
  it('certifies the exact reviewed result for each type', () => {
    expect(certify(h.overrideContext({}, {}, null), h.pauseParameters(), h.rpcPause())).toEqual(h.pauseAfter());
    expect(certify(h.overrideContext(), h.skipParameters(), h.rpcSkip())).toEqual(h.skipAfter());
    expect(certify(h.overrideContext(), h.adjustParameters(), h.rpcAdjust())).toEqual(h.adjustAfter());
  });
  const pause = [h.overrideContext({}, {}, null), h.pauseParameters()];
  const skip = [h.overrideContext(), h.skipParameters()];
  const adjust = [h.overrideContext(), h.adjustParameters()];
  it.each([
    ['not applied', adjust, h.rpcAdjust({ applied: false })], ['null', adjust, null], ['an array', adjust, [h.rpcAdjust()]], ['empty', adjust, {}],
    ['a different override type', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ override_type: 'skip_member' }) })],
    ['another container', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ container_id: OTHER }) })],
    ['another cycle start', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ cycle_start: '2026-12-01' }) })],
    ['another member', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ member_id: OTHER }) })],
    ['another amount', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ new_target: 7500 }) })],
    ['another currency', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ new_currency: 'USD' }) })],
    ['another reason', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ reason: 'other' }) })],
    ['another author', adjust, h.rpcAdjust({ override: h.rpcOverrideRow({ created_by: OTHER }) })],
    ['another cycle row', adjust, h.rpcAdjust({ cycle: h.rpcCycleRow({ id: OTHER }) })],
    ['a changed cycle status', adjust, h.rpcAdjust({ cycle: h.rpcCycleRow({ status: 'skipped' }) })],
    ['no previous row', adjust, h.rpcAdjust({ previous_target: null })],
    ['another previous row', adjust, h.rpcAdjust({ previous_target: h.rpcPrevious({ id: OTHER }) })],
    ['a still-current previous row', adjust, h.rpcAdjust({ previous_target: h.rpcPrevious({ is_current: true }) })],
    ['a previous row of another participant', adjust, h.rpcAdjust({ previous_target: h.rpcPrevious({ container_participant_id: OTHER }) })],
    ['a previous base-target row', adjust, h.rpcAdjust({ previous_target: h.rpcPrevious({ cycle_id: null }) })],
    ['a previous row with another amount', adjust, h.rpcAdjust({ previous_target: h.rpcPrevious({ target_amount: 4000 }) })],
    ['a previous row with another due date', adjust, h.rpcAdjust({ previous_target: h.rpcPrevious({ due_date: '2026-12-31' }) })],
    ['no replacement row', adjust, h.rpcAdjust({ new_target: null })],
    ['a replacement with another amount', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ target_amount: 1 }) })],
    ['a replacement with another currency', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ target_currency: 'USD' }) })],
    ['a replacement with another due date', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ due_date: '2027-01-01' }) })],
    ['a replacement that is not current', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ is_current: false }) })],
    ['a replacement for another participant', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ container_participant_id: OTHER }) })],
    ['a replacement in another cycle', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ cycle_id: OTHER }) })],
    ['a replacement set by another author', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ set_by: OTHER }) })],
    ['a replacement equal to the previous row', adjust, h.rpcAdjust({ new_target: h.rpcNewTarget({ id: h.TARGET_ID }) })],
    ['a skip with a replacement', skip, h.rpcSkip({ new_target: h.rpcNewTarget() })],
    ['a skip without the previous row', skip, h.rpcSkip({ previous_target: null })],
    ['a skip with a stored amount', skip, h.rpcSkip({ override: h.rpcOverrideRow({ override_type: 'skip_member', new_target: 1 }) })],
    ['a pause that left the cycle open', pause, h.rpcPause({ cycle: h.rpcCycleRow({ status: 'open' }) })],
    ['a pause with a superseded target', pause, h.rpcPause({ previous_target: h.rpcPrevious() })],
    ['a pause with a replacement', pause, h.rpcPause({ new_target: h.rpcNewTarget() })],
    ['a pause with a member', pause, h.rpcPause({ override: h.rpcOverrideRow({ override_type: 'pause_pool', member_id: h.MEMBER_ID, new_target: null, new_currency: null }) })],
  ])('rejects %s', (_label, [reviewed, parameters], rpc) => {
    expect(() => certify(reviewed, parameters, rpc)).toThrow();
  });
  it('tolerates the extra columns that to_jsonb returns', () => {
    expect(certify(...adjust, h.rpcAdjust({ override: { ...h.rpcOverrideRow(), future_column: 1 }, extra: true }))).toEqual(h.adjustAfter());
  });
});

describe('cycleOverrideResultMatches', () => {
  it('matches only the exact reviewed result', () => {
    const proposal = { after: v.cycleOverrideStateSchema.parse(h.adjustAfter()) };
    expect(v.cycleOverrideResultMatches(proposal, h.adjustAfter())).toBe(true);
    for (const changes of [{ effect: 'member_target_removed' }, { reason: 'other' }, { cycle_status_after: 'skipped' }, { extra: 1 },
      { new_target: { ...h.adjustAfter().new_target, target_amount: 1 } }, { previous_target: null }]) {
      expect(v.cycleOverrideResultMatches(proposal, { ...h.adjustAfter(), ...changes })).toBe(false);
    }
    expect(v.cycleOverrideResultMatches(proposal, null)).toBe(false);
  });
});
