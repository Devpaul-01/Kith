jest.mock('../../../src/services/search.service');
jest.mock('../../../src/services/container.service');

const search = require('../../../src/services/search.service');
const containers = require('../../../src/services/container.service');
const { resolveTarget } = require('../../../src/agent/services/target-resolution.service');
const { TARGET_PURPOSES } = require('../../../src/agent/validators/target-resolution.validator');
const { chatInputSchema } = require('../../../src/agent/validators/read-turn.validator');
const { BusinessRuleError } = require('../../../src/utils/errors');
const { context } = require('../../helpers/agent-proposal');

const actor = context();
const admin = { ...actor, member: { ...actor.member, role: 'admin' } };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const found = (candidates) => ({ query: 'wedding', status: 'ok', candidates, has_more: false });

// One row per sensitive (tier 4) tool that can be reached by describing its target in chat.
const container = () => ({ id: id(1), name: 'Wedding', container_type: 'event', status: 'active', match_type: 'exact', score: 1 });
const task = () => ({ id: id(2), container_id: id(100), title: 'Tent setup', assigned_to: id(3), status: 'pending', due_date: '2026-12-03', match_type: 'exact', score: 1 });
const taskArgs = (c) => ({ containerId: c.container_id, taskId: c.id });
const taskPayload = (c) => ({ container_id: c.container_id, task_id: c.id });
const member = () => ({ id: id(4), display_name: 'Ada Obi', role: 'member', is_proxy: false, match_type: 'exact', score: 1 });
const group = () => ({ id: id(5), name: 'Cousins', description: 'Family cousins', created_at: '2026-01-01T00:00:00Z', match_type: 'exact', score: 1 });
const CASES = [
  { purpose: 'delete_container', module: 'container-deletion-proposal', select: 'selectContainerDeletion', search: 'findContainers',
    field: 'selected_container_deletion', candidate: container, payload: (c) => ({ container_id: c.id }), args: (c) => ({ containerId: c.id }) },
  { purpose: 'complete_container', module: 'container-completion-proposal', select: 'selectContainerCompletion', search: 'findContainers',
    field: 'selected_container_completion', candidate: container, payload: (c) => ({ container_id: c.id }), args: (c) => ({ containerId: c.id }) },
  { purpose: 'delete_task', module: 'task-deletion-proposal', select: 'selectTaskDeletion', search: 'findTasks',
    field: 'selected_task_deletion', candidate: task, payload: taskPayload, args: taskArgs },
  { purpose: 'override_task_status', module: 'task-status-override-proposal', select: 'selectTaskStatusOverride', search: 'findTasks',
    field: 'selected_task_status_override', candidate: task, payload: taskPayload, args: taskArgs },
  { purpose: 'delete_member', module: 'member-deletion-proposal', select: 'selectMemberDeletion', search: 'findMembers',
    field: 'selected_member_deletion', candidate: member, payload: (m) => ({ member_id: m.id }), args: (m) => ({ memberId: m.id }) },
  { purpose: 'delete_group', module: 'group-deletion-proposal', select: 'selectGroupDeletion', search: 'findGroups',
    field: 'selected_group_deletion', candidate: group, payload: (g) => ({ group_id: g.id }), args: (g) => ({ groupId: g.id }) },
];

beforeEach(() => {
  jest.resetAllMocks();
  containers.getContainer.mockResolvedValue({ container: { name: 'Wedding' } });
});
afterEach(() => jest.restoreAllMocks());

const spyOnSelector = (spec) => jest.spyOn(require(`../../../src/agent/services/${spec.module}.service`), spec.select)
  .mockImplementation(async () => ({ picked: true }));

describe.each(CASES)('select_target for $purpose', (spec) => {
  it('is an accepted purpose', () => {
    expect(TARGET_PURPOSES).toContain(spec.purpose);
  });

  it('never binds automatically, even for one exact match, and shows a picker the client can send back verbatim', async () => {
    const candidate = spec.candidate();
    search[spec.search].mockResolvedValue(found([candidate]));
    const selector = spyOnSelector(spec);
    const result = await resolveTarget({ context: admin, purpose: spec.purpose, query: 'wedding', ...(spec.memberQuery ? { memberQuery: spec.memberQuery } : {}) });
    expect(result.kind).toBe('choose');
    expect(result.request).toMatchObject({ purpose: spec.purpose, selected_field: spec.field, status: 'single_match' });
    const [shown] = result.request.candidates;
    expect(shown.selection).toEqual(spec.payload(candidate));
    // The very value the picker returns must be accepted by the chat endpoint as this field.
    expect(chatInputSchema.safeParse({ message: 'That one.', [spec.field]: shown.selection }).success).toBe(true);
    expect(selector).toHaveBeenCalledWith(expect.objectContaining({ context: admin, ...spec.args(candidate) }));
  });

  it('is unavailable to a member and never searches', async () => {
    const result = await resolveTarget({ context: actor, purpose: spec.purpose, query: 'wedding' });
    expect(result).toEqual({ kind: 'unavailable', reason: 'admin_required' });
    expect(search[spec.search]).not.toHaveBeenCalled();
  });

  it('reports not_found when the target is not eligible', async () => {
    search[spec.search].mockResolvedValue(found([spec.candidate()]));
    jest.spyOn(require(`../../../src/agent/services/${spec.module}.service`), spec.select)
      .mockRejectedValue(new BusinessRuleError('Not eligible'));
    const result = await resolveTarget({ context: admin, purpose: spec.purpose, query: 'wedding' });
    expect(result).toMatchObject({ kind: 'not_found', ineligible_matches: 1 });
  });

  it('needs details when the user gave nothing to search for', async () => {
    expect(await resolveTarget({ context: admin, purpose: spec.purpose })).toEqual({ kind: 'needs_details' });
  });
});
