// Agent recurring-pool creation schemas (workspace.validator.js).
const {
  recurringContainerCreationDataSchema, recurringContainerCreationStateSchema,
  buildRecurringContainerCreationState, buildContainerCreationState,
  containerCreationDataSchema, containerCreationStateKeys,
  recurringStartIsInPast, utcCalendarDate, RECURRENCE_CADENCES,
} = require('../../../src/validators/workspace.validator');

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const base = (overrides = {}) => ({
  name: 'Rent pool', container_type: 'recurring', recurrence_cadence: 'monthly',
  recurrence_start: '2026-12-01', enable_money: true, ...overrides,
});

describe('recurring container creation data', () => {
  it('normalizes omitted optional fields to explicit defaults', () => {
    expect(recurringContainerCreationDataSchema.parse(base())).toEqual({
      name: 'Rent pool', subtitle: null, description: null, container_type: 'recurring',
      enable_money: true, enable_tasks: false, recurrence_cadence: 'monthly', recurrence_days: null,
      recurrence_start: '2026-12-01', recurrence_end: null, budget_target: null,
    });
  });

  it.each(RECURRENCE_CADENCES.filter((cadence) => cadence !== 'custom'))('accepts the %s cadence without recurrence_days', (cadence) => {
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_cadence: cadence })).success).toBe(true);
  });

  it('requires recurrence_days for custom and forbids it otherwise', () => {
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_cadence: 'custom' })).success).toBe(false);
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_cadence: 'custom', recurrence_days: 14 })).success).toBe(true);
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_days: 14 })).success).toBe(false);
    for (const days of [0, -1, 1.5, 367]) {
      expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_cadence: 'custom', recurrence_days: days })).success).toBe(false);
    }
  });

  it('requires an explicit valid start date and an end that is not before it', () => {
    const { recurrence_start, ...withoutStart } = base();
    expect(recurringContainerCreationDataSchema.safeParse(withoutStart).success).toBe(false);
    for (const date of ['2026-02-30', 'next month', '12/01/2026', '2026-12-01T00:00:00Z']) {
      expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_start: date })).success).toBe(false);
    }
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_end: '2026-11-30' })).success).toBe(false);
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_end: '2026-12-01' })).success).toBe(true);
    expect(recurringContainerCreationDataSchema.safeParse(base({ recurrence_end: null })).success).toBe(true);
  });

  it('accepts a positive two-decimal budget only when money is enabled', () => {
    expect(recurringContainerCreationDataSchema.parse(base({ budget_target: 1500.5 })).budget_target).toBe(1500.5);
    expect(recurringContainerCreationDataSchema.safeParse(base({ budget_target: 100, enable_money: false })).success).toBe(false);
    for (const amount of [0, -5, 1.234, Number.NaN, Infinity, 1e13]) {
      expect(recurringContainerCreationDataSchema.safeParse(base({ budget_target: amount })).success).toBe(false);
    }
  });

  it('is strict: no currency, rate, public-link, carry-forward or event fields', () => {
    for (const extra of [{ budget_currency: 'USD' }, { carry_forward_unpaid: true }, { auto_generate_cycles: false },
      { public_token: 'x' }, { event_date: '2026-12-01' }, { exchange_rate: 1.2 }, { workspace_id: WORKSPACE_ID }]) {
      expect(recurringContainerCreationDataSchema.safeParse(base(extra)).success).toBe(false);
    }
  });

  it('rejects NUL and unpaired surrogates but keeps valid emoji', () => {
    expect(recurringContainerCreationDataSchema.safeParse(base({ name: 'Pool\u0000' })).success).toBe(false);
    expect(recurringContainerCreationDataSchema.safeParse(base({ name: 'Pool \uD800' })).success).toBe(false);
    expect(recurringContainerCreationDataSchema.parse(base({ name: 'Pool 🎉' })).name).toBe('Pool 🎉');
  });

  it('is distinguished from event data by container_type in the union', () => {
    expect(containerCreationDataSchema.safeParse(base()).success).toBe(true);
    expect(containerCreationDataSchema.safeParse({ name: 'Picnic', container_type: 'event' }).success).toBe(true);
    expect(containerCreationDataSchema.safeParse({ name: 'Picnic', container_type: 'event', recurrence_cadence: 'monthly' }).success).toBe(false);
  });
});

describe('recurring container creation state', () => {
  const state = (data = base(), overrides = {}) => buildRecurringContainerCreationState({
    data, workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorMemberId: MEMBER_ID,
    workspaceBaseCurrency: 'GBP', ...overrides,
  });

  it('fixes every non-requested business field', () => {
    expect(state(base({ budget_target: 200, recurrence_end: '2027-12-01' }))).toEqual({
      container_id: CONTAINER_ID, workspace_id: WORKSPACE_ID, name: 'Rent pool', subtitle: null, description: null,
      container_type: 'recurring', enable_money: true, enable_tasks: false,
      event_date: null, event_type: null, event_type_category: 'other',
      recurrence_cadence: 'monthly', recurrence_days: null, recurrence_start: '2026-12-01', recurrence_end: '2027-12-01',
      carry_forward_unpaid: false, auto_generate_cycles: true, budget_target: 200, budget_currency: 'GBP',
      public_token: null, public_show_names: true, cover_photos: [], status: 'active',
      outcome_details: null, outcome_files: [], converted_from_id: null, completed_at: null, deleted_at: null,
      created_by: MEMBER_ID,
    });
  });

  it('uses the workspace base currency only when a budget is set', () => {
    expect(state(base(), { workspaceBaseCurrency: 'NGN' })).toMatchObject({ budget_target: null, budget_currency: null });
    expect(state(base({ budget_target: 5 }), { workspaceBaseCurrency: 'NGN' })).toMatchObject({ budget_target: 5, budget_currency: 'NGN' });
  });

  it('rejects stored state with a half-set budget, carry-forward, or an inconsistent cadence', () => {
    const valid = state(base({ budget_target: 5 }));
    for (const change of [{ budget_currency: null }, { budget_target: null }, { carry_forward_unpaid: true },
      { recurrence_cadence: 'custom' }, { status: 'archived' }, { public_token: 'tok' }, { event_date: '2026-12-01' }]) {
      expect(recurringContainerCreationStateSchema.safeParse({ ...valid, ...change }).success).toBe(false);
    }
  });

  it('dispatches by type and lists the matching stored-state keys', () => {
    const event = buildContainerCreationState({ data: { name: 'Picnic', container_type: 'event' },
      workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, actorMemberId: MEMBER_ID, workspaceBaseCurrency: 'GBP' });
    expect(event).toMatchObject({ container_type: 'event', budget_currency: null, recurrence_cadence: null });
    expect(buildContainerCreationState({ data: base(), workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
      actorMemberId: MEMBER_ID, workspaceBaseCurrency: 'GBP' })).toMatchObject({ container_type: 'recurring' });
    expect(containerCreationStateKeys('recurring')).toEqual(expect.arrayContaining(['recurrence_start', 'budget_currency', 'container_id']));
    expect(containerCreationStateKeys('event')).toContain('event_date');
  });
});

describe('recurring start-date floor', () => {
  const now = new Date('2026-11-29T23:30:00.000Z');
  it('uses the UTC calendar date and rejects only past dates', () => {
    expect(utcCalendarDate(now)).toBe('2026-11-29');
    expect(recurringStartIsInPast('2026-11-28', now)).toBe(true);
    expect(recurringStartIsInPast('2026-11-29', now)).toBe(false);
    expect(recurringStartIsInPast('2026-11-30', now)).toBe(false);
  });
});
