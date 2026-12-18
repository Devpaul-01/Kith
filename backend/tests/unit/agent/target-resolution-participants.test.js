jest.mock('../../../src/services/search.service');
jest.mock('../../../src/services/container.service');
jest.mock('../../../src/agent/services/tool-registry.service', () => ({ executeReadTool: jest.fn() }));

const search = require('../../../src/services/search.service');
const { executeReadTool } = require('../../../src/agent/services/tool-registry.service');
const { resolveTarget } = require('../../../src/agent/services/target-resolution.service');
const { chatInputSchema } = require('../../../src/agent/validators/read-turn.validator');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { context } = require('../../helpers/agent-proposal');

const actor = context();
const admin = { ...actor, member: { ...actor.member, role: 'admin' } };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const found = (candidates) => ({ query: 'q', status: 'ok', candidates, has_more: false });
const pool = { id: id(1), name: 'Monthly Dues', container_type: 'recurring', status: 'active', match_type: 'exact', score: 1 };
const bayo = { id: id(2), display_name: 'Bayo Okafor', role: 'member', is_proxy: false, match_type: 'exact', score: 1 };
const PARTICIPANT = id(50);
const CASES = [
  ['update_participant', 'participant-update-proposal.service', 'selectParticipantUpdate', 'selected_participant_update'],
  ['set_target', 'participant-target-proposal.service', 'selectTargetSet', 'selected_participant_target'],
  ['remove_participant', 'participant-removal-proposal.service', 'selectParticipantRemoval', 'selected_participant_removal'],
];

beforeEach(() => {
  jest.resetAllMocks();
  search.findContainers.mockResolvedValue(found([pool]));
  search.findMembers.mockResolvedValue(found([bayo]));
  require('../../../src/services/container.service').getContainer.mockResolvedValue({ container: { name: 'Monthly Dues' } });
  executeReadTool.mockResolvedValue({ participants: [{ id: PARTICIPANT, workspace_member_id: bayo.id, display_name: 'Bayo Okafor' }], pagination: { next_page: null } });
});
afterEach(() => jest.restoreAllMocks());

describe.each(CASES)('select_target for %s', (purpose, module, select, field) => {
  const selector = () => jest.spyOn(require(`../../../src/agent/services/${module}`), select).mockImplementation(async () => ({ ok: true }));

  it('is unavailable to a member', async () => {
    expect(await resolveTarget({ context: actor, purpose, query: 'dues', memberQuery: 'Bayo Okafor' })).toEqual({ kind: 'unavailable', reason: 'admin_required' });
  });

  it('needs the container and the member', async () => {
    expect(await resolveTarget({ context: admin, purpose, query: 'dues' })).toEqual({ kind: 'needs_details' });
    expect(await resolveTarget({ context: admin, purpose, memberQuery: 'Bayo Okafor' })).toEqual({ kind: 'needs_details' });
  });

  it('finds the participant record from the container and member and shows a picker, never binding on its own', async () => {
    const chosen = selector();
    const result = await resolveTarget({ context: admin, purpose, query: 'dues', memberQuery: 'Bayo Okafor' });
    expect(executeReadTool).toHaveBeenCalledWith(expect.objectContaining({ name: 'list_participants', context: admin, args: expect.objectContaining({ container_id: pool.id }) }));
    expect(chosen).toHaveBeenCalledWith({ context: admin, containerId: pool.id, participantId: PARTICIPANT });
    expect(result.kind).toBe('choose');
    expect(result.request).toMatchObject({ selected_field: field, status: 'single_match',
      candidates: [{ selection: { container_id: pool.id, participant_id: PARTICIPANT }, title: 'Bayo Okafor in Monthly Dues' }] });
    expect(chatInputSchema.safeParse({ message: 'That one.', [field]: result.request.candidates[0].selection }).success).toBe(true);
  });

  it('reports not_found when the member is not a participant, and never selects', async () => {
    const chosen = selector();
    executeReadTool.mockResolvedValue({ participants: [{ id: id(60), workspace_member_id: id(99) }], pagination: { next_page: null } });
    expect(await resolveTarget({ context: admin, purpose, query: 'dues', memberQuery: 'Bayo Okafor' })).toMatchObject({ kind: 'not_found', ineligible_matches: 1 });
    expect(chosen).not.toHaveBeenCalled();
  });

  it('reads further pages of participants', async () => {
    selector();
    executeReadTool
      .mockResolvedValueOnce({ participants: [{ id: id(60), workspace_member_id: id(99) }], pagination: { next_page: 2 } })
      .mockResolvedValueOnce({ participants: [{ id: PARTICIPANT, workspace_member_id: bayo.id }], pagination: { next_page: null } });
    const result = await resolveTarget({ context: admin, purpose, query: 'dues', memberQuery: 'Bayo Okafor' });
    expect(result.request.candidates[0].selection.participant_id).toBe(PARTICIPANT);
    expect(executeReadTool).toHaveBeenCalledTimes(2);
  });

  it('reports not_found when the selector refuses', async () => {
    jest.spyOn(require(`../../../src/agent/services/${module}`), select).mockRejectedValue(new BusinessRuleError('No'));
    expect(await resolveTarget({ context: admin, purpose, query: 'dues', memberQuery: 'Bayo Okafor' })).toMatchObject({ kind: 'not_found' });
  });
});
