const v = require('../../../src/validators/member-update.validator');

const ID = '33333333-3333-4333-8333-333333333333';
const base = (member = {}) => ({
  workspace_id: '11111111-1111-4111-8111-111111111111', actor_member_id: '22222222-2222-4222-8222-222222222222', member_role: 'admin',
  member: { member_id: ID, display_name: 'Chika', relationship_to_head: null, relationship_category: 'other', date_of_birth: null,
    admin_notes: null, role: 'member', is_proxy: false, has_linked_account: false, updated_at: '2026-11-14T12:00:00.000Z', ...member },
});
const params = (selection, args) => v.memberUpdateParametersFromArgs(selection, args);

describe('memberUpdateArgumentsSchema', () => {
  it('requires at least one editable field', () => {
    expect(v.memberUpdateArgumentsSchema.safeParse({}).success).toBe(false);
    expect(v.memberUpdateArgumentsSchema.safeParse({ display_name: 'Chika O' }).success).toBe(true);
  });

  it.each([
    [{ role: 'admin' }], [{ is_active: false }], [{ is_proxy: true }], [{ proxy_managed_by: ID }], [{ version: 'x' }],
    [{ user_id: ID }], [{ email: 'a@b.co' }], [{ member_id: ID, display_name: 'Chika O' }],
    [{ display_name: 'x' }], [{ display_name: 'a'.repeat(81) }], [{ display_name: 'Bad\u0000name' }],
    [{ relationship_category: 'colleague' }], [{ date_of_birth: '1990-13-01' }], [{ date_of_birth: 'last year' }],
    [{ admin_notes: 'a'.repeat(1001) }], [{ relationship_to_head: 'a'.repeat(101) }],
  ])('rejects unsupported or invalid input %j', (args) => {
    expect(v.memberUpdateArgumentsSchema.safeParse(args).success).toBe(false);
  });

  it('trims text and turns empty clearable text into null', () => {
    expect(v.memberUpdateArgumentsSchema.parse({ display_name: '  Chika O  ', admin_notes: '   ', relationship_to_head: '' }))
      .toEqual({ display_name: 'Chika O', admin_notes: null, relationship_to_head: null });
  });
});

describe('memberUpdateParametersFromArgs', () => {
  it('keeps canonical field order and binds the selected member', () => {
    expect(params(base(), { admin_notes: 'Prefers calls', display_name: 'Chika O' }))
      .toEqual({ member_id: ID, display_name: 'Chika O', admin_notes: 'Prefers calls' });
  });

  it.each([
    ['same display name', base(), { display_name: 'Chika' }],
    ['same category', base(), { relationship_category: 'other' }],
    ['clearing an unset note', base(), { admin_notes: null }],
    ['clearing an unset birth date', base(), { date_of_birth: null }],
    ['same birth date', base({ date_of_birth: '1990-02-03' }), { date_of_birth: '1990-02-03' }],
  ])('rejects %s', (_label, selection, args) => {
    expect(() => params(selection, args)).toThrow();
  });

  it('applies to proxies and linked members alike and never reports role or link changes', () => {
    for (const member of [{ is_proxy: true }, { has_linked_account: true, role: 'admin' }]) {
      const selection = base(member);
      expect(v.memberUpdateAfter(selection, params(selection, { relationship_to_head: 'Cousin' }))).toEqual({
        member_id: ID, changes: { relationship_to_head: 'Cousin' }, updated_at: 'on_approval' });
    }
  });

  it('allows clearing fields that hold a value', () => {
    const selection = base({ admin_notes: 'x', date_of_birth: '1990-02-03', relationship_to_head: 'Cousin' });
    expect(v.memberUpdateAfter(selection, params(selection, { admin_notes: null, date_of_birth: null, relationship_to_head: null })).changes)
      .toEqual({ relationship_to_head: null, date_of_birth: null, admin_notes: null });
  });

  it('rejects a snapshot that is not an active, structured member', () => {
    expect(() => params({ ...base(), member_role: 'member' }, { display_name: 'Chika O' })).toThrow();
    expect(() => params(base({ updated_at: 'nope' }), { display_name: 'Chika O' })).toThrow();
    expect(() => params({ ...base(), extra: true }, { display_name: 'Chika O' })).toThrow();
  });
});

describe('memberUpdateResultMatches', () => {
  const selection = base();
  const proposal = { after: v.memberUpdateAfter(selection, params(selection, { display_name: 'Chika O' })) };
  const result = { member_id: ID, changes: { display_name: 'Chika O' }, updated_at: '2026-11-14T13:00:00.000Z' };

  it('accepts only the reviewed changes', () => {
    expect(v.memberUpdateResultMatches(proposal, result)).toBe(true);
    expect(v.memberUpdateResultMatches(proposal, { ...result, changes: { display_name: 'Other' } })).toBe(false);
    expect(v.memberUpdateResultMatches(proposal, { ...result, member_id: '44444444-4444-4444-8444-444444444444' })).toBe(false);
    expect(v.memberUpdateResultMatches(proposal, { ...result, updated_at: 'on_approval' })).toBe(false);
    expect(v.memberUpdateResultMatches(proposal, { ...result, changes: { ...result.changes, role: 'admin' } })).toBe(false);
  });
});
