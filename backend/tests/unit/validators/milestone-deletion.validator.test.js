const v = require('../../../src/validators/milestone-deletion.validator');
const h = require('../../helpers/agent-milestone-deletion');

const OTHER = '44444444-4444-4444-8444-444444444444';

describe('milestoneDeletionTargetSchema and milestoneDeletionArgumentsSchema', () => {
  it('lowercases the id and rejects omissions, malformed ids and extras', () => {
    expect(v.milestoneDeletionTargetSchema.parse({ milestone_id: h.MILESTONE_ID.toUpperCase() })).toEqual({ milestone_id: h.MILESTONE_ID });
    for (const bad of [{}, { milestone_id: 'x' }, { milestone_id: h.MILESTONE_ID, force: true },
      { milestone_id: h.MILESTONE_ID, workspace_id: h.WORKSPACE_ID }, { id: h.MILESTONE_ID }, null, []]) {
      expect(v.milestoneDeletionTargetSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('accepts only an empty object as model arguments, never a force or hard-delete option', () => {
    expect(v.milestoneDeletionArgumentsSchema.parse({})).toEqual({});
    for (const bad of [null, [], { force: true }, { hard_delete: true }, { milestone_id: h.MILESTONE_ID }, { delete_photos: true },
      { notify: false }, { reason: 'duplicate' }, { deleted_at: h.REVIEWED_TIME }]) {
      expect(v.milestoneDeletionArgumentsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('milestoneDeletionContextSchema', () => {
  it.each([
    ['a birth milestone', {}], ['a long title', { title: 'x'.repeat(500) }],
    ...['graduation', 'wedding', 'death', 'migration', 'achievement', 'custom'].map((milestone_type) => [`a ${milestone_type} milestone`, { milestone_type }]),
  ])('accepts %s', (_label, milestone) => {
    expect(v.milestoneDeletionContextSchema.safeParse(h.deletionContext(milestone)).success).toBe(true);
  });
  it.each([['a non-admin', { member_role: 'member' }], ['an extra key', { extra: 1 }], ['a malformed actor', { actor_member_id: 'x' }],
    ['a missing workspace', { workspace_id: undefined }]])('rejects %s', (_label, changes) => {
    expect(v.milestoneDeletionContextSchema.safeParse(h.deletionContext({}, changes)).success).toBe(false);
  });
  it.each([[{ milestone_id: 'x' }], [{ title: '' }], [{ title: 'x'.repeat(501) }], [{ milestone_date: '12/09/2026' }],
    [{ milestone_date: '2026-09-12T00:00:00Z' }], [{ milestone_type: 'party' }], [{ created_at: 'x' }], [{ updated_at: 'x' }],
    [{ description: 'PRIVATE' }], [{ photos: [] }], [{ deleted_at: null }], [{ extra: 1 }]])(
    'rejects a malformed milestone (private fields are never part of the snapshot) %j', (milestone) => {
      expect(v.milestoneDeletionContextSchema.safeParse(h.deletionContext(milestone)).success).toBe(false);
    });
});

describe('row schemas', () => {
  it('keep the needed columns and strip unknown ones, including the description', () => {
    const read = v.milestoneDeletionReadRowSchema.parse({ ...h.milestoneRow(), photos: [{ path: 'PRIVATE' }], created_by: 'x' });
    expect(read).toEqual(h.milestoneRow());
    expect(read).not.toHaveProperty('photos');
    expect(v.milestoneDeletionReadRowSchema.safeParse(h.milestoneRow({ description: null })).success).toBe(true);
    expect(v.milestoneDeletionUpdatedRowSchema.parse({ ...h.updatedRow(), title: 'x', photos: [] })).toEqual(h.updatedRow());
  });
  it.each([[{ id: 'x' }], [{ title: '' }], [{ milestone_type: 'x' }], [{ milestone_date: 'x' }], [{ created_at: 'x' }], [{ updated_at: 'x' }],
    [{ description: 5 }]])('rejects a malformed read row %j', (changes) => {
    expect(v.milestoneDeletionReadRowSchema.safeParse(h.milestoneRow(changes)).success).toBe(false);
  });
  it.each([[{ deleted_at: null }], [{ deleted_at: 'x' }], [{ updated_at: undefined }], [{ id: 'x' }], [{ workspace_id: 'x' }]])(
    'rejects an updated row that is not a certified soft delete %j', (changes) => {
      expect(v.milestoneDeletionUpdatedRowSchema.safeParse(h.updatedRow(changes)).success).toBe(false);
    });
});

describe('milestoneDeletionParametersFromArgs', () => {
  it('resolves the milestone from the selection and accepts only empty arguments', () => {
    expect(v.milestoneDeletionParametersFromArgs(h.deletionContext(), {})).toEqual(h.parameters());
    expect(() => v.milestoneDeletionParametersFromArgs(h.deletionContext(), { force: true })).toThrow();
    expect(() => v.milestoneDeletionParametersFromArgs({ ...h.deletionContext(), member_role: 'member' }, {})).toThrow();
  });
});

describe('milestoneDeletionAfter', () => {
  it('states the soft delete, the retained photos and never a hard delete', () => {
    expect(v.milestoneDeletionAfter(h.deletionContext(), h.parameters())).toEqual(v.milestoneDeletionAfterSchema.parse(h.after()));
    const planned = v.milestoneDeletionAfter(h.deletionContext({ title: 'Move to Lagos', milestone_type: 'migration', milestone_date: '2026-01-02' }), h.parameters());
    expect(planned.effects).toEqual(h.after().effects);
    expect(planned.milestone).toEqual({ milestone_id: h.MILESTONE_ID, title: 'Move to Lagos', milestone_date: '2026-01-02', milestone_type: 'migration',
      milestone_record: 'deleted', deleted_at: 'on_approval', updated_at: 'on_approval' });
  });
  it('rejects a different milestone or unreviewed parameters', () => {
    expect(() => v.milestoneDeletionAfter(h.deletionContext(), h.parameters({ milestone_id: OTHER }))).toThrow(/selected milestone/);
    expect(() => v.milestoneDeletionAfter(h.deletionContext(), { ...h.parameters(), force: true })).toThrow();
    expect(() => v.milestoneDeletionAfter(h.deletionContext(), { milestone_id: 'x' })).toThrow();
  });
});

describe('after and result schemas', () => {
  it('rejects any claim that hides or changes an effect', () => {
    expect(v.milestoneDeletionAfterSchema.safeParse(h.after()).success).toBe(true);
    for (const milestone of [{ milestone_record: 'kept' }, { deleted_at: '2026-12-10T12:00:00.000Z' }, { updated_at: h.REVIEWED_TIME }, { milestone_id: 'x' },
      { title: '' }, { milestone_type: 'x' }, { milestone_date: 'x' }, { extra: 1 }]) {
      expect(v.milestoneDeletionAfterSchema.safeParse(h.after(milestone)).success).toBe(false);
    }
    for (const changes of [{ deletion: 'hard_delete' }, { hard_delete: 'performed' }, { visibility: 'visible' }, { photos: 'deleted' },
      { photos: 'deleted_from_storage' }, { containers: 'changed' }, { notification: 'sent' }, { audit_history: 'cleared' }, { extra: 1 }]) {
      expect(v.milestoneDeletionAfterSchema.safeParse(h.after({}, changes)).success).toBe(false);
    }
    expect(v.milestoneDeletionAfterSchema.safeParse({ ...h.after(), extra: 1 }).success).toBe(false);
  });
  it.each([[{ milestone_id: 'x' }], [{ deleted_at: null }], [{ updated_at: 'x' }], [{ title: 'x' }], [{ extra: 1 }]])(
    'rejects a malformed result %j', (changes) => {
      expect(v.milestoneDeletionResultSchema.safeParse(h.result(changes)).success).toBe(false);
    });
});

describe('milestoneDeletionResultMatches', () => {
  const proposal = () => ({ after: v.milestoneDeletionAfterSchema.parse(h.after()), parameters: h.parameters() });
  it('matches the reviewed milestone', () => {
    expect(v.milestoneDeletionResultMatches(proposal(), h.result())).toBe(true);
  });
  it('rejects another milestone, non-objects and extra keys', () => {
    expect(v.milestoneDeletionResultMatches(proposal(), h.result({ milestone_id: OTHER }))).toBe(false);
    for (const bad of [null, undefined, 'x', [], { ...h.result(), extra: 1 }]) expect(v.milestoneDeletionResultMatches(proposal(), bad)).toBe(false);
  });
  it('rejects a result that matches the card but not the parameters', () => {
    expect(v.milestoneDeletionResultMatches({ ...proposal(), parameters: h.parameters({ milestone_id: OTHER }) }, h.result())).toBe(false);
  });
});

describe('reviewedMilestoneDeletionSchema', () => {
  const reviewed = (changes = {}) => ({ userId: h.ACTOR_ID, proposalId: h.PROPOSAL_ID, expected: h.deletionContext(), parameters: h.parameters(), ...changes });
  it('accepts exactly the reviewed shape', () => {
    expect(v.reviewedMilestoneDeletionSchema.safeParse(reviewed()).success).toBe(true);
    for (const bad of [{ userId: 'x' }, { proposalId: 'x' }, { expected: null }, { parameters: null }, { extra: 1 }]) {
      expect(v.reviewedMilestoneDeletionSchema.safeParse(reviewed(bad)).success).toBe(false);
    }
  });
});
