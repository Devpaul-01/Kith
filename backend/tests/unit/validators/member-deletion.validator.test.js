const v = require('../../../src/validators/member-deletion.validator');
const h = require('../../helpers/agent-member-deletion');

const OTHER = '44444444-4444-4444-8444-444444444444';
const ZERO = { other_active_admin_count: 1, participation_count: 0, open_task_count: 0, unsettled_entry_count: 0, paid_entry_count: 0, managed_proxy_count: 0 };

describe('memberDeletionTargetSchema and memberDeletionArgumentsSchema', () => {
  it('lowercases the id and rejects omissions, malformed ids and extras', () => {
    expect(v.memberDeletionTargetSchema.parse({ member_id: h.MEMBER_ID.toUpperCase() })).toEqual({ member_id: h.MEMBER_ID });
    for (const bad of [{}, { member_id: 'x' }, { member_id: h.MEMBER_ID, force: true }, { member_id: h.MEMBER_ID, workspace_id: h.WORKSPACE_ID }, null, []]) {
      expect(v.memberDeletionTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('accepts only an empty object as model arguments, never a force or hard-delete option', () => {
    expect(v.memberDeletionArgumentsSchema.parse({})).toEqual({});
    for (const bad of [null, [], { force: true }, { force: 'true' }, { hard_delete: true }, { member_id: h.MEMBER_ID }, { role: 'member' },
      { notify: false }, { reason: 'left' }, { deleted_at: h.REVIEWED_TIME }]) {
      expect(v.memberDeletionArgumentsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('memberDeletionContextSchema', () => {
  it.each([
    ['a plain member', {}, {}], ['a proxy without an account', { is_proxy: true, has_linked_account: false }, {}],
    ['an inactive member', { is_active: false }, {}], ['an admin while another admin exists', { role: 'admin' }, { other_active_admin_count: 1 }],
    ['an inactive admin even with no other admin', { role: 'admin', is_active: false }, { other_active_admin_count: 0 }],
    ['zero counts', {}, ZERO],
  ])('accepts %s', (_label, member, effects) => {
    expect(v.memberDeletionContextSchema.safeParse(h.deletionContext(member, effects)).success).toBe(true);
  });
  it('never represents the last active admin as removable', () => {
    expect(v.memberDeletionContextSchema.safeParse(h.deletionContext({ role: 'admin' }, { other_active_admin_count: 0 })).success).toBe(false);
  });
  it('never represents the acting admin as the target', () => {
    expect(v.memberDeletionContextSchema.safeParse(h.deletionContext({ member_id: h.ACTOR_ID })).success).toBe(false);
  });
  it.each([['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a malformed actor', { actor_member_id: 'x' }],
    ['a missing workspace', { workspace_id: undefined }]])('rejects %s', (_label, changes) => {
    expect(v.memberDeletionContextSchema.safeParse(h.deletionContext({}, {}, changes)).success).toBe(false);
  });
  it.each([[{ member_id: 'x' }], [{ display_name: '' }], [{ display_name: 'x'.repeat(501) }], [{ role: 'owner' }], [{ is_proxy: 'no' }],
    [{ is_active: null }], [{ has_linked_account: 1 }], [{ updated_at: 'x' }], [{ user_id: h.USER_ID }], [{ admin_notes: 'private' }], [{ extra: 1 }]])(
    'rejects a malformed member (private fields are never part of the snapshot) %j', (member) => {
      expect(v.memberDeletionContextSchema.safeParse(h.deletionContext(member)).success).toBe(false);
    });
  it.each([[{ other_active_admin_count: -1 }], [{ participation_count: 1.5 }], [{ open_task_count: 1000001 }], [{ unsettled_entry_count: '1' }],
    [{ paid_entry_count: null }], [{ managed_proxy_count: undefined }], [{ extra: 1 }]])('rejects malformed counts %j', (effects) => {
    expect(v.memberDeletionContextSchema.safeParse(h.deletionContext({}, effects)).success).toBe(false);
  });
  it('does not treat paid entries as a restriction: a soft delete is allowed with them', () => {
    expect(v.memberDeletionContextSchema.safeParse(h.deletionContext({}, { paid_entry_count: 40 })).success).toBe(true);
  });
});

describe('row schemas', () => {
  it('keep the needed columns and strip unknown ones', () => {
    const read = v.memberDeletionReadRowSchema.parse({ ...h.memberRow(), admin_notes: 'PRIVATE', date_of_birth: '2000-01-01' });
    expect(read).toEqual(h.memberRow());
    expect(v.memberDeletionUpdatedRowSchema.parse({ ...h.updatedRow(), secret: 'x' })).toEqual(h.updatedRow());
  });
  it.each([[{ id: 'x' }], [{ user_id: 'x' }], [{ role: 'owner' }], [{ display_name: '' }], [{ is_active: 'yes' }], [{ updated_at: 'x' }],
    [{ deleted_at: h.REVIEWED_TIME }]])('rejects a malformed or already deleted read row %j', (changes) => {
    expect(v.memberDeletionReadRowSchema.safeParse(h.memberRow(changes)).success).toBe(false);
  });
  it('accepts a read row without a linked account', () => {
    expect(v.memberDeletionReadRowSchema.safeParse(h.memberRow({ user_id: null })).success).toBe(true);
  });
  it.each([[{ is_active: true }], [{ deleted_at: null }], [{ deleted_at: 'x' }], [{ updated_at: undefined }], [{ role: 'x' }], [{ id: 'x' }]])(
    'rejects an updated row that is not a certified soft delete %j', (changes) => {
      expect(v.memberDeletionUpdatedRowSchema.safeParse(h.updatedRow(changes)).success).toBe(false);
    });
});

describe('memberDeletionParametersFromArgs', () => {
  it('resolves the member from the selection and accepts only empty arguments', () => {
    expect(v.memberDeletionParametersFromArgs(h.deletionContext(), {})).toEqual(h.parameters());
    expect(() => v.memberDeletionParametersFromArgs(h.deletionContext(), { force: true })).toThrow();
    expect(() => v.memberDeletionParametersFromArgs({ ...h.deletionContext(), member_role: 'member' }, {})).toThrow();
  });
});

describe('memberDeletionAfter', () => {
  it('states the soft delete, the real counts, the best-effort follow-ups and never a hard delete', () => {
    expect(v.memberDeletionAfter(h.deletionContext(), h.parameters())).toEqual(v.memberDeletionAfterSchema.parse(h.after()));
    const planned = v.memberDeletionAfter(h.deletionContext({ role: 'admin' }, { other_active_admin_count: 7, participation_count: 9, open_task_count: 8,
      unsettled_entry_count: 6, paid_entry_count: 5, managed_proxy_count: 4 }), h.parameters());
    expect(planned.effects).toMatchObject({ deletion: 'soft_delete', hard_delete: 'not_performed', workspace_access: 'revoked', other_active_admin_count: 7,
      preserved: { participation_count: 9, open_task_count: 8, unsettled_entry_count: 6, paid_entry_count: 5, managed_proxy_count: 4,
        participations: 'preserved', tasks: 'preserved', ledger_entries: 'preserved', audit_history: 'preserved' },
      membership_cache: 'invalidation_requested' });
    expect(planned.member).toMatchObject({ role: 'admin', member_record: 'removed', is_active: false, deleted_at: 'on_approval', updated_at: 'on_approval' });
  });
  it('plans no notification recipient for a member without an account', () => {
    expect(v.memberDeletionAfter(h.deletionContext({ is_proxy: true, has_linked_account: false }), h.parameters()).effects.notification)
      .toEqual({ type: 'member_removed', recipient_count: 0, mode: 'best_effort_after_removal' });
  });
  it('rejects a different member or unreviewed parameters', () => {
    expect(() => v.memberDeletionAfter(h.deletionContext(), h.parameters({ member_id: OTHER }))).toThrow(/selected member/);
    expect(() => v.memberDeletionAfter(h.deletionContext(), { ...h.parameters(), force: true })).toThrow();
    expect(() => v.memberDeletionAfter(h.deletionContext(), { member_id: 'x' })).toThrow();
  });
});

describe('after and result schemas', () => {
  it('rejects any claim that hides or changes an effect', () => {
    expect(v.memberDeletionAfterSchema.safeParse(h.after()).success).toBe(true);
    for (const member of [{ member_record: 'kept' }, { is_active: true }, { deleted_at: '2026-12-10T12:00:00.000Z' }, { updated_at: h.REVIEWED_TIME },
      { member_id: 'x' }, { display_name: '' }, { extra: 1 }]) {
      expect(v.memberDeletionAfterSchema.safeParse(h.after(member)).success).toBe(false);
    }
    const effects = h.after().effects;
    for (const changes of [{ deletion: 'hard_delete' }, { hard_delete: 'performed' }, { workspace_access: 'kept' }, { membership_cache: 'invalidated' },
      { notification: { ...effects.notification, recipient_count: 2 } }, { notification: { ...effects.notification, type: 'other' } },
      { notification: { ...effects.notification, mode: 'guaranteed' } },
      { preserved: { ...effects.preserved, ledger_entries: 'removed' } }, { preserved: { ...effects.preserved, tasks: 'deleted' } },
      { preserved: { ...effects.preserved, participations: 'removed' } }, { preserved: { ...effects.preserved, audit_history: 'cleared' } },
      { preserved: { ...effects.preserved, paid_entry_count: -1 } }, { other_active_admin_count: -1 }, { extra: 1 }]) {
      expect(v.memberDeletionAfterSchema.safeParse({ member: h.after().member, effects: { ...effects, ...changes } }).success).toBe(false);
    }
    expect(v.memberDeletionAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it.each([[{ member_id: 'x' }], [{ is_active: true }], [{ deleted_at: null }], [{ updated_at: 'x' }], [{ membership_cache: 'invalidated' }],
    [{ membership_cache: undefined }], [{ extra: 1 }]])('rejects a malformed result %j', (changes) => {
    expect(v.memberDeletionResultSchema.safeParse(h.result(changes)).success).toBe(false);
  });
});

describe('memberDeletionResultMatches', () => {
  const proposal = () => ({ after: v.memberDeletionAfterSchema.parse(h.after()), parameters: h.parameters() });
  it('matches the reviewed member', () => {
    expect(v.memberDeletionResultMatches(proposal(), h.result())).toBe(true);
  });
  it('rejects another member, non-objects and extra keys', () => {
    expect(v.memberDeletionResultMatches(proposal(), h.result({ member_id: OTHER }))).toBe(false);
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) expect(v.memberDeletionResultMatches(proposal(), bad)).toBe(false);
  });
});

describe('reviewedMemberDeletionSchema', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: h.PROPOSAL_ID, expected: h.deletionContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedMemberDeletionSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedMemberDeletionSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
});
