const v = require('../../../src/validators/participant-update.validator');
const { updateContext, updateAfterState, CONTAINER_ID, PARTICIPANT_ID } = require('../../helpers/agent-participant-update');

const OTHER = '44444444-4444-4444-8444-444444444444';
const params = (selection, args) => v.participantUpdateParametersFromArgs(selection, args);

describe('participantUpdateArgumentsSchema', () => {
  it('requires at least one editable field', () => {
    expect(v.participantUpdateArgumentsSchema.safeParse({}).success).toBe(false);
    expect(v.participantUpdateArgumentsSchema.safeParse({ money_enabled: true }).success).toBe(true);
  });
  it.each([
    [{ exclude_from_public: true }], [{ workspace_member_id: OTHER }], [{ container_id: CONTAINER_ID, role: 'Host' }],
    [{ participant_id: PARTICIPANT_ID, role: 'Host' }], [{ target_amount: '5' }], [{ added_by: OTHER }], [{ member_role: 'admin' }],
    [{ money_enabled: 'true' }], [{ tasks_enabled: 1 }], [{ role: 'r'.repeat(81) }], [{ notes: 'n'.repeat(501) }],
    [{ role: 'bad\u0000' }], [{ notes: 5 }], [null], [[]],
  ])('rejects unsupported or invalid input %j', (args) => {
    expect(v.participantUpdateArgumentsSchema.safeParse(args).success).toBe(false);
  });
  it('trims text, accepts maximum lengths and turns empty clearable text into null', () => {
    expect(v.participantUpdateArgumentsSchema.parse({ role: '  Host ', notes: '   ' })).toEqual({ role: 'Host', notes: null });
    expect(v.participantUpdateArgumentsSchema.safeParse({ role: 'r'.repeat(80), notes: 'n'.repeat(500) }).success).toBe(true);
    expect(v.participantUpdateArgumentsSchema.parse({ role: null })).toEqual({ role: null });
  });
  it('canonicalises key order', () => {
    expect(Object.keys(v.participantUpdateArgumentsSchema.parse({ notes: 'x', role: 'y', tasks_enabled: true, money_enabled: true })))
      .toEqual(['money_enabled', 'tasks_enabled', 'role', 'notes']);
  });
});

describe('participantUpdateTargetSchema', () => {
  it('lowercases both ids and rejects extras', () => {
    expect(v.participantUpdateTargetSchema.parse({ container_id: CONTAINER_ID.toUpperCase(), participant_id: PARTICIPANT_ID.toUpperCase() }))
      .toEqual({ container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID });
    for (const bad of [{ container_id: CONTAINER_ID }, { participant_id: PARTICIPANT_ID }, { container_id: 'x', participant_id: PARTICIPANT_ID },
      { container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, member_id: OTHER }]) {
      expect(v.participantUpdateTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('participantUpdateParametersFromArgs', () => {
  it('stores canonical ordered parameters bound to the selected row', () => {
    expect(params(updateContext(), { notes: 'Bring chairs', money_enabled: true, role: ' Host ' })).toEqual({
      container_id: CONTAINER_ID, participant_id: PARTICIPANT_ID, money_enabled: true, role: 'Host', notes: 'Bring chairs' });
  });
  it.each([
    ['money', { money_enabled: false }], ['tasks', { tasks_enabled: false }], ['a null role', { role: null }], ['a null note', { notes: null }],
  ])('rejects an unchanged %s value', (_label, args) => {
    expect(() => params(updateContext(), args)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });
  it('rejects an unchanged text value', () => {
    expect(() => params(updateContext({}, { role: 'Host' }), { role: 'Host' })).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => params(updateContext({}, { notes: 'Same' }), { notes: ' Same ' })).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });
  it.each([
    ['money on while the container feature is off', { enable_money: false }, {}, { money_enabled: true }],
    ['tasks on while the container feature is off', { enable_tasks: false }, {}, { tasks_enabled: true }],
    ['money off with confirmed ledger entries', { paid_entry_count: 1 }, { money_enabled: true }, { money_enabled: false }],
    ['tasks off with open tasks', { open_task_count: 3 }, { tasks_enabled: true }, { tasks_enabled: false }],
  ])('rejects %s', (_label, context, participant, args) => {
    expect(() => params(updateContext(context, participant), args)).toThrow(expect.objectContaining({ code: 'BUSINESS_RULE_VIOLATION' }));
  });
  it('allows the opposite direction of a blocked change and unrelated fields while a guard is active', () => {
    const blocked = updateContext({ paid_entry_count: 2, open_task_count: 2 }, { money_enabled: true, tasks_enabled: true });
    expect(params(blocked, { role: 'Treasurer' }).role).toBe('Treasurer');
    expect(() => params(updateContext({ enable_money: false, paid_entry_count: 2 }, { money_enabled: true }), { notes: 'ok' })).not.toThrow();
  });
  it('allows turning tracking off at zero counts and on when the feature is enabled', () => {
    expect(params(updateContext({}, { money_enabled: true, tasks_enabled: true }), { money_enabled: false, tasks_enabled: false }).money_enabled).toBe(false);
    expect(params(updateContext(), { money_enabled: true, tasks_enabled: true }).tasks_enabled).toBe(true);
  });
});

describe('participantUpdateAfter', () => {
  it('projects the complete stored row and keeps unrelated columns', () => {
    const selection = updateContext({}, { role: 'Usher', notes: 'Old', exclude_from_public: true });
    const parameters = params(selection, { money_enabled: true, notes: null });
    expect(v.participantUpdateAfter(selection, parameters)).toEqual(updateAfterState({ money_enabled: true, role: 'Usher', notes: null, exclude_from_public: true }));
  });
  it('rejects a different container, participant or an unchanged/blocked change set', () => {
    const selection = updateContext();
    const parameters = params(selection, { money_enabled: true });
    expect(() => v.participantUpdateAfter(selection, { ...parameters, container_id: OTHER })).toThrow();
    expect(() => v.participantUpdateAfter(selection, { ...parameters, participant_id: OTHER })).toThrow();
    expect(() => v.participantUpdateAfter(selection, { ...parameters, money_enabled: false })).toThrow();
    expect(() => v.participantUpdateAfter(updateContext({ enable_money: false }), parameters)).toThrow();
  });
});

describe('participantUpdateResultMatches and schemas', () => {
  const proposal = () => { const selection = updateContext(); const parameters = params(selection, { role: 'Host' });
    return { after: v.participantUpdateAfter(selection, parameters) }; };
  it('matches only the exact planned row', () => {
    expect(v.participantUpdateResultMatches(proposal(), proposal().after)).toBe(true);
    for (const changes of [{ role: 'Other' }, { money_enabled: true }, { exclude_from_public: true }, { participant_id: OTHER }, { container_id: OTHER }, { notes: 'x' }]) {
      expect(v.participantUpdateResultMatches(proposal(), { ...proposal().after, ...changes })).toBe(false);
    }
    expect(v.participantUpdateResultMatches(proposal(), { ...proposal().after, extra: 1 })).toBe(false);
    expect(v.participantUpdateResultMatches(proposal(), null)).toBe(false);
  });
  it('requires an active event or recurring container, an admin actor, and non-negative integer counts', () => {
    expect(v.participantUpdateContextSchema.safeParse(updateContext({ container_type: 'recurring' })).success).toBe(true);
    for (const changes of [{ container_status: 'archived' }, { container_type: 'other' }, { member_role: 'member' }, { open_task_count: -1 },
      { paid_entry_count: 1.5 }, { extra: 1 }, { participant: { ...updateContext().participant, extra: 1 } }]) {
      expect(v.participantUpdateContextSchema.safeParse(updateContext(changes)).success).toBe(false);
    }
  });
});
