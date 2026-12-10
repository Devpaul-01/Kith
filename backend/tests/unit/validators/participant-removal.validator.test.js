const v = require('../../../src/validators/participant-removal.validator');
const h = require('../../helpers/agent-participant-removal');

const OTHER = '44444444-4444-4444-8444-444444444444';
const STATUSES = ['active', 'completed', 'archived', 'cancelled'];

describe('participantRemovalTargetSchema', () => {
  it('lowercases the ids and rejects omissions, malformed ids and extras', () => {
    expect(v.participantRemovalTargetSchema.parse({ container_id: h.CONTAINER_ID.toUpperCase(), participant_id: h.PARTICIPANT_ID.toUpperCase() }))
      .toEqual({ container_id: h.CONTAINER_ID, participant_id: h.PARTICIPANT_ID });
    for (const bad of [{}, { container_id: h.CONTAINER_ID }, { participant_id: h.PARTICIPANT_ID }, { container_id: 'x', participant_id: h.PARTICIPANT_ID },
      { container_id: h.CONTAINER_ID, participant_id: 'x' }, { container_id: h.CONTAINER_ID, participant_id: h.PARTICIPANT_ID, member_id: h.MEMBER_ID }, null, []]) {
      expect(v.participantRemovalTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('participantRemovalArgumentsSchema', () => {
  it('accepts only an empty object', () => {
    expect(v.participantRemovalArgumentsSchema.parse({})).toEqual({});
  });
  it.each([[null], [[]], [{ participant_id: h.PARTICIPANT_ID }], [{ container_id: h.CONTAINER_ID }], [{ force: true }], [{ workspace_member_id: h.MEMBER_ID }],
    [{ reason: 'left the group' }], [{ notify: true }], [{ keep_targets: true }]])('rejects model-supplied input %j', (args) => {
    expect(v.participantRemovalArgumentsSchema.safeParse(args).success).toBe(false);
  });
});

describe('participantRemovalContextSchema', () => {
  it.each(STATUSES)('accepts an exact snapshot in a %s container, with zero counts and no role too', (status) => {
    expect(v.participantRemovalContextSchema.parse(h.removalContext({ status }))).toEqual(h.removalContext({ status }));
    expect(v.participantRemovalContextSchema.safeParse(h.removalContext({ status, container_type: 'recurring' }, { role: null, member_active: false,
      selected_member_proxy: true, selected_member_role: 'admin' }, { unsettled_entry_count: 0, open_task_count: 0, target_count: 0, carry_forward_count: 0 })).success)
      .toBe(true);
  });
  it.each([
    ['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a malformed actor', { actor_member_id: 'x' }],
    ['a missing workspace', { workspace_id: undefined }],
  ])('rejects %s', (_label, changes) => {
    expect(v.participantRemovalContextSchema.safeParse(h.removalContext({}, {}, {}, changes)).success).toBe(false);
  });
  it.each([[{ status: 'deleted' }], [{ container_type: 'other' }], [{ name: '' }], [{ name: 'x'.repeat(501) }], [{ updated_at: 'x' }],
    [{ enable_money: 'yes' }], [{ extra: 1 }], [{ container_id: 'x' }]])('rejects a malformed container %j', (container) => {
    expect(v.participantRemovalContextSchema.safeParse(h.removalContext(container)).success).toBe(false);
  });
  it.each([[{ participant_id: 'x' }], [{ workspace_member_id: 'x' }], [{ display_name: '' }], [{ display_name: 'x'.repeat(501) }],
    [{ selected_member_role: 'owner' }], [{ selected_member_proxy: 'no' }], [{ member_active: null }], [{ role: 'x'.repeat(2001) }], [{ role: 5 }],
    [{ money_enabled: 1 }], [{ tasks_enabled: null }], [{ exclude_from_public: 'x' }], [{ added_at: 'x' }], [{ notes: 'private note' }], [{ extra: 1 }]])(
    'rejects a malformed participant (notes are never part of the snapshot) %j', (participant) => {
      expect(v.participantRemovalContextSchema.safeParse(h.removalContext({}, participant)).success).toBe(false);
    });
  it.each([[{ unsettled_entry_count: -1 }], [{ open_task_count: 1.5 }], [{ target_count: 1000001 }], [{ carry_forward_count: '1' }], [{ extra: 1 }],
    [{ paid_entry_count: 1 }], [{ paid_entry_count: '0' }]])('rejects malformed counts and any paid entry %j', (effects) => {
    expect(v.participantRemovalContextSchema.safeParse(h.removalContext({}, {}, effects)).success).toBe(false);
  });
});

describe('participantRemovalReadRowSchema and participantRemovalDeletedRowSchema', () => {
  it('keep the needed columns and strip unknown ones (including notes and the member join)', () => {
    const row = v.participantRemovalReadRowSchema.parse(h.participantRow({ secret: 'x' }));
    expect(row).not.toHaveProperty('secret');
    expect(row).not.toHaveProperty('notes');
    expect(row).not.toHaveProperty('workspace_members');
    expect(v.participantRemovalDeletedRowSchema.parse({ ...h.deletedRow(), secret: 'x' })).toEqual(h.deletedRow());
  });
  it.each([[{ id: 'x' }], [{ container_id: null }], [{ workspace_member_id: 'x' }], [{ role: 5 }], [{ money_enabled: 'yes' }], [{ added_at: 'x' }]])(
    'rejects a malformed row %j', (changes) => {
      expect(v.participantRemovalReadRowSchema.safeParse(h.participantRow(changes)).success).toBe(false);
    });
  it.each([[{ id: 'x' }], [{ container_id: undefined }], [{ workspace_member_id: null }]])('rejects a malformed deleted row %j', (changes) => {
    expect(v.participantRemovalDeletedRowSchema.safeParse(h.deletedRow(changes)).success).toBe(false);
  });
});

describe('participantRemovalParametersFromArgs', () => {
  it('resolves the participant from the selection and accepts only empty arguments', () => {
    expect(v.participantRemovalParametersFromArgs(h.removalContext(), {})).toEqual(h.parameters());
    expect(() => v.participantRemovalParametersFromArgs(h.removalContext(), { force: true })).toThrow();
    expect(() => v.participantRemovalParametersFromArgs({ ...h.removalContext(), member_role: 'member' }, {})).toThrow();
  });
});

describe('participantRemovalAfter', () => {
  it.each(STATUSES)('states the removal in a %s container with everything preserved', (status) => {
    expect(v.participantRemovalAfter(h.removalContext({ status }), h.parameters()))
      .toEqual(v.participantRemovalAfterSchema.parse(h.after()));
  });
  it('reports the real counts, the irreversible cascade and never claims entries, tasks or the member account change', () => {
    const planned = v.participantRemovalAfter(h.removalContext({}, {}, { unsettled_entry_count: 9, open_task_count: 8, target_count: 7, carry_forward_count: 6 }), h.parameters());
    expect(planned.effects.deleted_with_participant).toEqual({ target_count: 7, carry_forward_count: 6, irreversible: true });
    expect(planned.effects.preserved).toEqual({ unsettled_entry_count: 9, open_task_count: 8, ledger_entries: 'preserved', tasks: 'preserved', audit_history: 'preserved' });
    expect(planned.effects).toMatchObject({ member_account: 'unchanged', paid_entry_count: 0, notification: 'none' });
    expect(planned.participant).toMatchObject({ display_name: 'Tunde Bello', participant_record: 'removed', container_name: 'Family savings pool' });
  });
  it('rejects a different participant, a different container or unreviewed parameters', () => {
    expect(() => v.participantRemovalAfter(h.removalContext(), h.parameters({ participant_id: OTHER }))).toThrow(/selected participant/);
    expect(() => v.participantRemovalAfter(h.removalContext(), h.parameters({ container_id: OTHER }))).toThrow(/selected participant/);
    expect(() => v.participantRemovalAfter(h.removalContext(), { ...h.parameters(), extra: 1 })).toThrow();
    expect(() => v.participantRemovalAfter(h.removalContext(), { container_id: 'x' })).toThrow();
  });
});

describe('after and result schemas', () => {
  it('rejects any claim that hides the cascade or changes anything else', () => {
    expect(v.participantRemovalAfterSchema.safeParse(h.after()).success).toBe(true);
    for (const participant of [{ participant_record: 'kept' }, { participant_id: 'x' }, { display_name: '' }, { extra: 1 }]) {
      expect(v.participantRemovalAfterSchema.safeParse(h.after(participant)).success).toBe(false);
    }
    const effects = h.after().effects;
    for (const changes of [{ member_account: 'deleted' }, { paid_entry_count: 1 }, { notification: 'sent' },
      { deleted_with_participant: { ...effects.deleted_with_participant, irreversible: false } },
      { deleted_with_participant: { target_count: 4, carry_forward_count: 1 } },
      { deleted_with_participant: { ...effects.deleted_with_participant, target_count: -1 } },
      { preserved: { ...effects.preserved, ledger_entries: 'removed' } }, { preserved: { ...effects.preserved, tasks: 'deleted' } },
      { preserved: { ...effects.preserved, audit_history: 'cleared' } }, { extra: 1 }]) {
      expect(v.participantRemovalAfterSchema.safeParse({ participant: h.after().participant, effects: { ...effects, ...changes } }).success).toBe(false);
    }
    expect(v.participantRemovalAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it.each([[{ container_id: 'x' }], [{ participant_id: null }], [{ workspace_member_id: undefined }], [{ extra: 1 }]])('rejects a malformed result %j', (changes) => {
    expect(v.participantRemovalResultSchema.safeParse(h.result(changes)).success).toBe(false);
  });
});

describe('participantRemovalResultMatches', () => {
  const proposal = () => ({ after: v.participantRemovalAfterSchema.parse(h.after()), parameters: h.parameters() });
  it('matches the reviewed container, participant and member', () => {
    expect(v.participantRemovalResultMatches(proposal(), h.result())).toBe(true);
  });
  it.each([[{ container_id: OTHER }], [{ participant_id: OTHER }], [{ workspace_member_id: OTHER }]])('rejects a result that differs from the plan: %j', (changes) => {
    expect(v.participantRemovalResultMatches(proposal(), h.result(changes))).toBe(false);
  });
  it('rejects non-objects and results with extra keys', () => {
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) expect(v.participantRemovalResultMatches(proposal(), bad)).toBe(false);
  });
});

describe('reviewedParticipantRemovalSchema', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: h.PROPOSAL_ID, expected: h.removalContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedParticipantRemovalSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedParticipantRemovalSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
});
