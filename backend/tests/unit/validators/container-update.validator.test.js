const v = require('../../../src/validators/container-update.validator');

const ID = '33333333-3333-4333-8333-333333333333';
const base = (container = {}, extra = {}) => ({
  workspace_id: '11111111-1111-4111-8111-111111111111', actor_member_id: '22222222-2222-4222-8222-222222222222',
  member_role: 'admin', workspace_base_currency: 'GBP', ...extra,
  container: { container_id: ID, name: 'Picnic', subtitle: null, description: null, container_type: 'event', status: 'active',
    event_date: null, event_type: null, event_type_category: 'other', recurrence_start: null, recurrence_end: null,
    carry_forward_unpaid: false, budget_target: null, budget_currency: null, public_show_names: true,
    enable_money: false, enable_tasks: false, updated_at: '2026-11-14T12:00:00.000Z', ...container },
});
const pool = (container = {}) => base({ container_type: 'recurring', recurrence_start: '2026-12-01', ...container });
const params = (selection, args) => v.containerUpdateParametersFromArgs(selection, args);

describe('containerUpdateArgumentsSchema', () => {
  it('requires at least one editable field', () => {
    expect(v.containerUpdateArgumentsSchema.safeParse({}).success).toBe(false);
    expect(v.containerUpdateArgumentsSchema.safeParse({ name: 'Big picnic' }).success).toBe(true);
  });

  it.each([
    [{ cover_photos: [] }], [{ budget_currency: 'USD' }], [{ status: 'archived' }], [{ public_token: 'x' }],
    [{ container_id: ID, name: 'Big picnic' }], [{ enable_money: false }], [{ enable_tasks: false }],
    [{ name: 'x' }], [{ name: 'a'.repeat(101) }], [{ event_type_category: 'party' }], [{ budget_target: 0 }],
  ])('rejects unsupported or invalid input %j', (args) => {
    expect(v.containerUpdateArgumentsSchema.safeParse(args).success).toBe(false);
  });

  it('trims text and turns empty clearable text into null', () => {
    expect(v.containerUpdateArgumentsSchema.parse({ name: '  Big picnic  ', subtitle: '   ' }))
      .toEqual({ name: 'Big picnic', subtitle: null });
  });
});

describe('containerUpdateParametersFromArgs', () => {
  it('keeps canonical field order and binds the selected container', () => {
    expect(params(base(), { subtitle: 'Sunny', name: 'Big picnic' }))
      .toEqual({ container_id: ID, name: 'Big picnic', subtitle: 'Sunny' });
  });

  it.each([
    ['same value', base(), { name: 'Picnic' }],
    ['already enabled money', base({ enable_money: true }), { enable_money: true }],
    ['already enabled tasks', base({ enable_tasks: true }), { enable_tasks: true }],
    ['event field on a pool', pool(), { event_type: 'Party' }],
    ['pool field on an event', base(), { carry_forward_unpaid: true }],
    ['budget without money tracking', base(), { budget_target: 50 }],
    ['budget in another currency', base({ enable_money: true, budget_target: 10, budget_currency: 'USD' }), { budget_target: 50 }],
    ['recurrence_end before start', pool(), { recurrence_end: '2026-11-30' }],
    ['clearing an unset budget', base(), { budget_target: null }],
  ])('rejects %s', (_label, selection, args) => {
    expect(() => params(selection, args)).toThrow();
  });

  it('allows a budget together with enabling money, and derives the base currency', () => {
    const selection = base();
    const parameters = params(selection, { enable_money: true, budget_target: 50 });
    expect(v.containerUpdateAfter(selection, parameters)).toEqual({
      container_id: ID, changes: { budget_target: 50, budget_currency: 'GBP', enable_money: true }, updated_at: 'on_approval',
    });
  });

  it('clears the budget and its currency together', () => {
    const selection = base({ enable_money: true, budget_target: 10, budget_currency: 'GBP' });
    expect(v.containerUpdateAfter(selection, params(selection, { budget_target: null })).changes)
      .toEqual({ budget_target: null, budget_currency: null });
  });

  it('allows pool fields on a pool', () => {
    expect(v.containerUpdateAfter(pool(), params(pool(), { recurrence_end: '2099-01-01', carry_forward_unpaid: true })).changes)
      .toEqual({ recurrence_end: '2099-01-01', carry_forward_unpaid: true });
  });
});

describe('containerUpdateResultMatches', () => {
  const selection = base();
  const parameters = params(selection, { name: 'Big picnic' });
  const proposal = { after: v.containerUpdateAfter(selection, parameters) };
  const result = { container_id: ID, changes: { name: 'Big picnic' }, updated_at: '2026-11-14T13:00:00.000Z' };

  it('accepts only the reviewed changes', () => {
    expect(v.containerUpdateResultMatches(proposal, result)).toBe(true);
    expect(v.containerUpdateResultMatches(proposal, { ...result, changes: { name: 'Other' } })).toBe(false);
    expect(v.containerUpdateResultMatches(proposal, { ...result, container_id: '44444444-4444-4444-8444-444444444444' })).toBe(false);
    expect(v.containerUpdateResultMatches(proposal, { ...result, updated_at: 'on_approval' })).toBe(false);
  });
});

describe('recurrenceEndIsInPast', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  it('is clock dependent only through its argument', () => {
    expect(v.recurrenceEndIsInPast('2026-11-30', now)).toBe(true);
    expect(v.recurrenceEndIsInPast('2026-12-01', now)).toBe(false);
    expect(v.recurrenceEndIsInPast(null, now)).toBe(false);
  });
});
