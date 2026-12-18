jest.mock('../../../src/services/search.service');
jest.mock('../../../src/services/container.service');

const search = require('../../../src/services/search.service');
const { resolveTarget } = require('../../../src/agent/services/target-resolution.service');
const { chatInputSchema } = require('../../../src/agent/validators/read-turn.validator');
const { selectTargetArgsSchema } = require('../../../src/agent/validators/target-resolution.validator');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { context } = require('../../helpers/agent-proposal');

const actor = context();
const admin = { ...actor, member: { ...actor.member, role: 'admin' } };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n, name, matchType = 'exact') => ({ id: id(n), display_name: name, role: 'member', is_proxy: false, match_type: matchType, score: 1 });
const found = (candidates) => ({ query: 'q', status: 'ok', candidates, has_more: false });
const DIRECTORY = [person(1, 'Bayo Okafor'), person(2, 'Chidi Okafor'), person(3, 'Bayo Jr'), person(4, 'Ada Okafor')];

// Behaves like the real search: exact on a full name, substring on part of one.
const directory = ({ query }) => {
  const needle = query.toLowerCase();
  const hits = DIRECTORY.map((m) => ({ ...m, match_type: m.display_name.toLowerCase() === needle ? 'exact' : 'substring' }))
    .filter((m) => m.display_name.toLowerCase().includes(needle));
  const exact = hits.filter((m) => m.match_type === 'exact');
  return Promise.resolve(found(exact.length ? exact : hits));
};
const spy = (module, name, impl) => jest.spyOn(require(`../../../src/agent/services/${module}`), name).mockImplementation(impl);
const accepted = (field, payload) => chatInputSchema.safeParse({ message: 'That one.', [field]: payload }).success;

beforeEach(() => {
  jest.resetAllMocks();
  search.findMembers.mockImplementation(directory);
  require('../../../src/services/container.service').getContainer.mockResolvedValue({ container: { name: 'x' } });
});
afterEach(() => jest.restoreAllMocks());

describe('select_target arguments', () => {
  it.each(['create_group', 'add_group_members', 'add_participants_batch'])('lets %s carry a member list', (purpose) => {
    expect(selectTargetArgsSchema.safeParse({ purpose, query: 'cousins', member_query: 'Ada, Chidi' }).success).toBe(true);
  });
  it('still refuses a member list for a purpose that names no member', () => {
    expect(selectTargetArgsSchema.safeParse({ purpose: 'delete_group', query: 'cousins', member_query: 'Ada' }).success).toBe(false);
  });
});

describe('create_group', () => {
  beforeEach(() => spy('group-proposal.service', 'selectGroupCreation', async ({ memberIds }) => ({ member_ids: memberIds })));

  it('is unavailable to a member', async () => {
    expect(await resolveTarget({ context: actor, purpose: 'create_group', memberQuery: 'Ada Okafor' })).toEqual({ kind: 'unavailable', reason: 'admin_required' });
  });

  it('offers an empty group when no members are named, never binding on its own', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'create_group' });
    expect(result.kind).toBe('choose');
    expect(result.request.candidates).toEqual([expect.objectContaining({ selection: { member_ids: [] }, title: 'Create an empty group' })]);
    expect(accepted('selected_group_creation', result.request.candidates[0].selection)).toBe(true);
  });

  it('resolves comma and "and" separated names to ids, in order, without repeats', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'create_group', memberQuery: 'Bayo Okafor, Chidi Okafor and bayo okafor' });
    expect(result.request.candidates[0].selection).toEqual({ member_ids: [id(1), id(2)] });
    expect(result.request.candidates[0].title).toBe('Create a group with Bayo Okafor, Chidi Okafor');
    expect(accepted('selected_group_creation', result.request.candidates[0].selection)).toBe(true);
  });

  it('asks which person when a name matches several, with names only', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'create_group', memberQuery: 'Bayo, Ada Okafor' });
    expect(result).toEqual({ kind: 'needs_details', ambiguous_member: 'Bayo', options: ['Bayo Okafor', 'Bayo Jr'] });
  });

  it('says which name was not found', async () => {
    expect(await resolveTarget({ context: admin, purpose: 'create_group', memberQuery: 'Ada Okafor, Zainab' }))
      .toEqual({ kind: 'not_found', ineligible_matches: 0, missing: 'member', name: 'Zainab' });
  });

  it('refuses more than 25 people', async () => {
    const names = Array.from({ length: 26 }, (_, n) => `Person ${n + 10}`).join(', ');
    expect(await resolveTarget({ context: admin, purpose: 'create_group', memberQuery: names })).toEqual({ kind: 'needs_details', max_members: 25 });
    expect(search.findMembers).not.toHaveBeenCalled();
  });

  it('reports not_found when the selector refuses the list', async () => {
    spy('group-proposal.service', 'selectGroupCreation', async () => { throw new BusinessRuleError('No'); });
    expect(await resolveTarget({ context: admin, purpose: 'create_group', memberQuery: 'Ada Okafor' })).toMatchObject({ kind: 'not_found', ineligible_matches: 1 });
  });
});

describe('add_group_members', () => {
  const cousins = { id: id(20), name: 'Cousins', description: null, created_at: '2026-01-01T00:00:00Z', match_type: 'exact', score: 1 };
  beforeEach(() => {
    search.findGroups.mockResolvedValue(found([cousins]));
    spy('group-proposal.service', 'selectGroupMembers', async ({ groupId, memberIds }) => ({ group_id: groupId, member_ids: memberIds }));
  });

  it('needs both the group and the members', async () => {
    expect(await resolveTarget({ context: admin, purpose: 'add_group_members', memberQuery: 'Ada Okafor' })).toEqual({ kind: 'needs_details' });
    expect(await resolveTarget({ context: admin, purpose: 'add_group_members', query: 'cousins' })).toEqual({ kind: 'needs_details' });
  });

  it('pairs the group with the resolved members as one picker candidate', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'add_group_members', query: 'cousins', memberQuery: 'Ada Okafor, Chidi Okafor' });
    expect(result.request).toMatchObject({ selected_field: 'selected_group_members', status: 'single_match',
      candidates: [{ selection: { group_id: id(20), member_ids: [id(4), id(2)] }, title: 'Add Ada Okafor, Chidi Okafor to Cousins' }] });
    expect(accepted('selected_group_members', result.request.candidates[0].selection)).toBe(true);
  });

  it('says the group is missing when none matches', async () => {
    search.findGroups.mockResolvedValue(found([]));
    expect(await resolveTarget({ context: admin, purpose: 'add_group_members', query: 'nobody', memberQuery: 'Ada Okafor' }))
      .toEqual({ kind: 'not_found', ineligible_matches: 0, missing: 'group' });
  });
});

describe('add_participants_batch', () => {
  const wedding = { id: id(30), name: 'Wedding 2027', container_type: 'event', status: 'active', match_type: 'exact', score: 1 };
  beforeEach(() => {
    search.findContainers.mockResolvedValue(found([wedding]));
    spy('participant-batch-proposal.service', 'selectParticipantBatch', async ({ containerId, memberIds }) => ({ container_id: containerId, member_ids: memberIds }));
  });

  it('builds the batch from the named members', async () => {
    const result = await resolveTarget({ context: admin, purpose: 'add_participants_batch', query: 'Wedding 2027', memberQuery: 'Bayo Okafor, Chidi Okafor' });
    expect(result.request.candidates[0].selection).toEqual({ container_id: id(30), member_ids: [id(1), id(2)] });
    expect(accepted('selected_participant_additions', result.request.candidates[0].selection)).toBe(true);
  });

  it('refuses more than 10 people', async () => {
    const names = Array.from({ length: 11 }, (_, n) => `Person ${n + 10}`).join(', ');
    expect(await resolveTarget({ context: admin, purpose: 'add_participants_batch', query: 'Wedding 2027', memberQuery: names }))
      .toEqual({ kind: 'needs_details', max_members: 10 });
  });

  it('stops at an ambiguous name instead of guessing the container too', async () => {
    expect(await resolveTarget({ context: admin, purpose: 'add_participants_batch', query: 'Wedding 2027', memberQuery: 'Bayo' }))
      .toMatchObject({ kind: 'needs_details', ambiguous_member: 'Bayo' });
  });
});
