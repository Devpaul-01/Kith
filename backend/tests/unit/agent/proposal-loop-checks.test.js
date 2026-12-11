jest.mock('../../../src/services/container.service', () => ({ getContainer: jest.fn() }));
jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { markAllNotificationsReadDefinition } = require('../../../src/agent/services/notification-proposal.service');
const { archiveContainerDefinition } = require('../../../src/agent/services/container-archive-proposal.service');
const { updateContainerDefinition } = require('../../../src/agent/services/container-update-proposal.service');
const { updateMemberDefinition } = require('../../../src/agent/services/member-update-proposal.service');
const { addParticipantsBatchDefinition } = require('../../../src/agent/services/participant-batch-proposal.service');
const { updateParticipantDefinition } = require('../../../src/agent/services/participant-update-proposal.service');
const { participantUpdateParametersFromArgs, participantUpdateAfter } = require('../../../src/validators/participant-update.validator');
const { setTargetDefinition } = require('../../../src/agent/services/participant-target-proposal.service');
const { targetSetParametersFromArgs, targetSetAfter, TARGET_SET_SUMMARY } = require('../../../src/validators/participant-target.validator');
const { overrideCycleDefinition } = require('../../../src/agent/services/cycle-override-proposal.service');
const { cycleOverrideParametersFromArgs, cycleOverrideAfter, CYCLE_OVERRIDE_SUMMARY } = require('../../../src/validators/cycle-override.validator');
const { participantBatchParametersFromArgs, participantBatchAfter } = require('../../../src/validators/participant-batch.validator');
const { addDisputeNoteDefinition } = require('../../../src/agent/services/dispute-note-proposal.service');
const { reassignTaskDefinition } = require('../../../src/agent/services/task-reassign-proposal.service');
const { bulkCreateTasksDefinition } = require('../../../src/agent/services/task-bulk-creation-proposal.service');
const { taskBulkParametersFromArgs, taskBulkAfter, TASK_BULK_SUMMARY } = require('../../../src/validators/task-bulk-creation.validator');
const bulk = require('../../helpers/agent-task-bulk');
const { overrideTaskStatusDefinition } = require('../../../src/agent/services/task-status-override-proposal.service');
const { taskStatusOverrideParametersFromArgs, taskStatusOverrideAfter, TASK_STATUS_OVERRIDE_SUMMARY } = require('../../../src/validators/task-status-override.validator');
const statusH = require('../../helpers/agent-task-status-override');
const { completeContainerDefinition } = require('../../../src/agent/services/container-completion-proposal.service');
const { containerCompletionParametersFromArgs, containerCompletionAfter, CONTAINER_COMPLETION_SUMMARY } = require('../../../src/validators/container-completion.validator');
const completionH = require('../../helpers/agent-container-completion');
const { deleteContainerDefinition } = require('../../../src/agent/services/container-deletion-proposal.service');
const { containerDeletionParametersFromArgs, containerDeletionAfter, CONTAINER_DELETION_SUMMARY } = require('../../../src/validators/container-deletion.validator');
const deletionH = require('../../helpers/agent-container-deletion');
const { removeParticipantDefinition } = require('../../../src/agent/services/participant-removal-proposal.service');
const { participantRemovalParametersFromArgs, participantRemovalAfter, PARTICIPANT_REMOVAL_SUMMARY } = require('../../../src/validators/participant-removal.validator');
const removalH = require('../../helpers/agent-participant-removal');
const { deleteMemberDefinition } = require('../../../src/agent/services/member-deletion-proposal.service');
const { memberDeletionParametersFromArgs, memberDeletionAfter, MEMBER_DELETION_SUMMARY } = require('../../../src/validators/member-deletion.validator');
const memberH = require('../../helpers/agent-member-deletion');
const { deleteTaskDefinition } = require('../../../src/agent/services/task-deletion-proposal.service');
const { taskDeletionParametersFromArgs, taskDeletionAfter, TASK_DELETION_SUMMARY } = require('../../../src/validators/task-deletion.validator');
const taskH = require('../../helpers/agent-task-deletion');
const { deleteMilestoneDefinition } = require('../../../src/agent/services/milestone-deletion-proposal.service');
const { milestoneDeletionParametersFromArgs, milestoneDeletionAfter, MILESTONE_DELETION_SUMMARY } = require('../../../src/validators/milestone-deletion.validator');
const milestoneH = require('../../helpers/agent-milestone-deletion');
const {
  taskReassignParametersFromSelection, taskReassignAfter, TASK_REASSIGN_SUMMARY,
  containerArchiveAfter, CONTAINER_ARCHIVE_SUMMARY, containerUpdateParametersFromArgs, containerUpdateAfter, CONTAINER_UPDATE_SUMMARY, memberUpdateParametersFromArgs, memberUpdateAfter, MEMBER_UPDATE_SUMMARY, disputeNoteParametersFromArgs, disputeNoteAfter, DISPUTE_NOTE_SUMMARY,
} = require('../../../src/agent/validators/proposal.validator');
const { context, member } = require('../../helpers/agent-proposal');

const MEMBER_ID = context().member.id;
const WORKSPACE_ID = context().workspace.id;
const CONTAINER_ID = '33333333-3333-4333-8333-333333333333';
const DISPUTE_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ID = '99999999-9999-4999-8999-999999999999';
const admin = { ...context(), member: { ...context().member, role: 'admin' } };
const archiveSelection = (changes = {}) => ({ workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin',
  container: { container_id: CONTAINER_ID, name: 'Wedding', container_type: 'event', status: 'active', enable_money: true,
    enable_tasks: false, updated_at: '2026-11-26T10:00:00.123456+00:00', ...changes } });
const noteSelection = () => ({ workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'member',
  dispute: { dispute_id: DISPUTE_ID, ledger_entry_id: OTHER_ID, raised_by: MEMBER_ID, reason: 'The amount is wrong',
    status: 'open', raised_at: '2026-11-16T12:03:00.000Z' } });
const expires = () => new Date(Date.now() + 60000).toISOString();
const archiveCard = (before, containerId = CONTAINER_ID) => ({ id: randomUUID(), tool: 'archive_container', tier: 3,
  summary: CONTAINER_ARCHIVE_SUMMARY, parameters: { container_id: containerId }, before, after: containerArchiveAfter(before), expires_at: expires() });
const noteCard = (before, note = 'Receipt sent') => {
  const parameters = disputeNoteParametersFromArgs(before, { note });
  return { id: randomUUID(), tool: 'add_dispute_note', tier: 2, summary: DISPUTE_NOTE_SUMMARY, parameters, before,
    after: disputeNoteAfter(before, parameters), expires_at: expires() };
};
const call = (name, args) => ({ id: 'call_1', name, arguments: JSON.stringify(args) });
const run = (card, tool, args, extra, options = {}) => {
  const chat = jest.fn().mockResolvedValueOnce({ toolCalls: [call(tool.name, args)] });
  const proposalSupport = { definitions: [markAllNotificationsReadDefinition, tool], create: jest.fn().mockResolvedValue(card), ...extra };
  return runReadTurnWithHistory({ data: { message: 'Do it' }, context: options.context || admin, provider: { chat }, proposalSupport });
};

describe('archive_container', () => {
  it('returns the card only when it matches the request selection', async () => {
    const before = archiveSelection();
    const card = archiveCard(before);
    const { reply } = await run(card, archiveContainerDefinition, {}, { containerArchiveSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another container', (before) => archiveCard(archiveSelection({ container_id: OTHER_ID }), OTHER_ID)],
    ['a different version', () => archiveCard(archiveSelection({ updated_at: '2026-11-26T10:30:00.000000+00:00' }))],
    ['a mismatched parameter', (before) => archiveCard(before, OTHER_ID)],
  ])('rejects a card for %s', async (_label, build) => {
    const before = archiveSelection();
    await expect(run(build(before), archiveContainerDefinition, {}, { containerArchiveSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = archiveSelection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Archive it' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, archiveContainerDefinition], create: jest.fn(), containerArchiveSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_container_archive).toEqual(before);
  });
});

describe('add_dispute_note', () => {
  it('returns the card only when it matches the selection and requested note', async () => {
    const before = noteSelection();
    const card = noteCard(before);
    const { reply } = await run(card, addDisputeNoteDefinition, { note: 'Receipt sent' }, { disputeNoteSelection: before }, { context: context() });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['a different note than requested', (before) => noteCard(before, 'Something else')],
    ['another dispute', () => noteCard({ ...noteSelection(), dispute: { ...noteSelection().dispute, dispute_id: OTHER_ID } })],
  ])('rejects a card with %s', async (_label, build) => {
    const before = noteSelection();
    await expect(run(build(before), addDisputeNoteDefinition, { note: 'Receipt sent' }, { disputeNoteSelection: before }, { context: context() }))
      .rejects.toBeDefined();
  });
});

describe('reassign_task', () => {
  const TASK_ID = '77777777-7777-4777-8777-777777777777';
  const ASSIGNEE_ID = '55555555-5555-4555-8555-555555555555';
  const at = '2026-11-26T10:00:00.123456+00:00';
  const selection = (changes = {}) => ({ workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin',
    container: { container_id: CONTAINER_ID, name: 'Wedding', status: 'active', enable_tasks: true, updated_at: at },
    task: { task_id: TASK_ID, title: 'Tent setup', status: 'pending', assigned_to: OTHER_ID, updated_at: at, ...changes },
    assignee: { member_id: ASSIGNEE_ID, display_name: 'Grace', member_role: 'member', is_active: true, is_proxy: false,
      member_updated_at: at, participant_id: DISPUTE_ID, participant_added_at: at, tasks_enabled: true } });
  const card = (before) => ({ id: randomUUID(), tool: 'reassign_task', tier: 3, summary: TASK_REASSIGN_SUMMARY,
    parameters: taskReassignParametersFromSelection(before), before, after: taskReassignAfter(before), expires_at: expires() });

  it('returns the card only when it matches the request selection', async () => {
    const before = selection();
    const { reply } = await run(card(before), reassignTaskDefinition, {}, { taskReassignmentSelection: before });
    expect(reply.proposal).toMatchObject({ tool: 'reassign_task', parameters: { task_id: TASK_ID, assignee_id: ASSIGNEE_ID } });
  });

  it.each([
    ['another task version', () => selection({ updated_at: '2026-11-26T10:30:00.000000+00:00' })],
    ['another task', () => selection({ task_id: OTHER_ID })],
  ])('rejects a card for %s', async (_label, other) => {
    const before = selection();
    await expect(run(card(other()), reassignTaskDefinition, {}, { taskReassignmentSelection: before })).rejects.toBeDefined();
  });
});

describe('update_container', () => {
  const updateSelection = (changes = {}) => ({ workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin',
    workspace_base_currency: 'GBP',
    container: { container_id: CONTAINER_ID, name: 'Wedding', subtitle: null, description: null, container_type: 'event',
      status: 'active', event_date: null, event_type: null, event_type_category: 'other', recurrence_start: null,
      recurrence_end: null, carry_forward_unpaid: false, budget_target: null, budget_currency: null, public_show_names: true,
      enable_money: false, enable_tasks: false, updated_at: '2026-11-26T10:00:00.123456+00:00', ...changes } });
  const updateCard = (before, args = { name: 'Big wedding' }, containerId = CONTAINER_ID) => {
    const parameters = { ...containerUpdateParametersFromArgs(before, args), container_id: containerId };
    return { id: randomUUID(), tool: 'update_container', tier: 3, summary: CONTAINER_UPDATE_SUMMARY, parameters, before,
      after: containerUpdateAfter(before, containerUpdateParametersFromArgs(before, args)), expires_at: expires() };
  };

  it('returns the card only when it matches the request selection', async () => {
    const before = updateSelection();
    const card = updateCard(before);
    const { reply } = await run(card, updateContainerDefinition, { name: 'Big wedding' }, { containerUpdateSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another container', () => updateCard(updateSelection({ container_id: OTHER_ID }), { name: 'Big wedding' }, OTHER_ID)],
    ['a different version', () => updateCard(updateSelection({ updated_at: '2026-11-26T10:30:00.000000+00:00' }))],
    ['a mismatched parameter', (before) => updateCard(before, { name: 'Big wedding' }, OTHER_ID)],
  ])('rejects a card for %s', async (_label, build) => {
    const before = updateSelection();
    await expect(run(build(before), updateContainerDefinition, { name: 'Big wedding' }, { containerUpdateSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = updateSelection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Rename it' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, updateContainerDefinition], create: jest.fn(), containerUpdateSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_container_update).toEqual(before);
  });
});

describe('update_member', () => {
  const TARGET_ID = '55555555-5555-4555-8555-555555555555';
  const updateSelection = (changes = {}) => ({ workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin',
    member: { member_id: TARGET_ID, display_name: 'Chika', relationship_to_head: null, relationship_category: 'other', date_of_birth: null,
      admin_notes: null, role: 'member', is_proxy: true, has_linked_account: false, updated_at: '2026-11-26T10:00:00.123456+00:00', ...changes } });
  const updateCard = (before, args = { display_name: 'Chika O' }, memberId = TARGET_ID) => {
    const parameters = { ...memberUpdateParametersFromArgs(before, args), member_id: memberId };
    return { id: randomUUID(), tool: 'update_member', tier: 3, summary: MEMBER_UPDATE_SUMMARY, parameters, before,
      after: memberUpdateAfter(before, memberUpdateParametersFromArgs(before, args)), expires_at: expires() };
  };

  it('returns the card only when it matches the request selection', async () => {
    const before = updateSelection();
    const card = updateCard(before);
    const { reply } = await run(card, updateMemberDefinition, { display_name: 'Chika O' }, { memberUpdateSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another member', () => updateCard(updateSelection({ member_id: OTHER_ID }), { display_name: 'Chika O' }, OTHER_ID)],
    ['a different version', () => updateCard(updateSelection({ updated_at: '2026-11-26T10:30:00.000000+00:00' }))],
    ['a mismatched parameter', (before) => updateCard(before, { display_name: 'Chika O' }, OTHER_ID)],
  ])('rejects a card for %s', async (_label, build) => {
    const before = updateSelection();
    await expect(run(build(before), updateMemberDefinition, { display_name: 'Chika O' }, { memberUpdateSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = updateSelection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Rename them' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, updateMemberDefinition], create: jest.fn(), memberUpdateSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_member_update).toEqual(before);
  });
});

describe('add_participants_batch', () => {
  const A = '55555555-5555-4555-8555-555555555555';
  const B = '66666666-6666-4666-8666-666666666666';
  const T = '2026-11-26T10:00:00.123456+00:00';
  const selection = (changes = {}) => ({ workspace_id: WORKSPACE_ID, workspace_name: 'Family', workspace_updated_at: T, actor_member_id: MEMBER_ID,
    member_role: 'admin', container_id: CONTAINER_ID, container_name: 'Wedding', container_type: 'event', container_status: 'active',
    enable_money: true, enable_tasks: true, container_updated_at: T,
    members: [A, B].map((id) => ({ workspace_member_id: id, display_name: `M${id[0]}`, selected_member_role: 'member', selected_member_proxy: false, selected_member_updated_at: T })), ...changes });
  const args = { participants: [{ workspace_member_id: A }, { workspace_member_id: B, role: 'Usher' }] };
  const batchCard = (before, request = args) => {
    const parameters = participantBatchParametersFromArgs(before, request);
    const id = randomUUID();
    return { id, tool: 'add_participants_batch', tier: 3, summary: 'Add the selected members to the selected container.', parameters, before,
      after: participantBatchAfter(before, parameters, id), expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = batchCard(before);
    const { reply } = await run(card, addParticipantsBatchDefinition, args, { participantBatchSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another container', () => batchCard(selection({ container_id: OTHER_ID }))],
    ['a different version', () => batchCard(selection({ container_updated_at: '2026-11-26T10:30:00.000000+00:00' }))],
    ['different roles than requested', (before) => batchCard(before, { participants: [{ workspace_member_id: A, role: 'Boss' }, { workspace_member_id: B }] })],
  ])('rejects a card for %s', async (_label, build) => {
    const before = selection();
    await expect(run(build(before), addParticipantsBatchDefinition, args, { participantBatchSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Add them' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, addParticipantsBatchDefinition], create: jest.fn(), participantBatchSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_participant_additions).toEqual(before);
  });
});

describe('update_participant', () => {
  const PARTICIPANT_ID = '55555555-5555-4555-8555-555555555555';
  const T = '2026-11-26T10:00:00.123456+00:00';
  const selection = (changes = {}, participant = {}) => ({ workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin',
    container_id: CONTAINER_ID, container_name: 'Wedding', container_type: 'event', container_status: 'active', enable_money: true,
    enable_tasks: true, container_updated_at: T,
    participant: { participant_id: PARTICIPANT_ID, workspace_member_id: OTHER_ID, display_name: 'Chika', selected_member_role: 'member',
      selected_member_proxy: false, money_enabled: false, tasks_enabled: false, role: null, notes: null, exclude_from_public: false,
      added_at: T, ...participant },
    open_task_count: 0, paid_entry_count: 0, ...changes });
  const args = { money_enabled: true, role: 'Host' };
  const participantCard = (before, request = args) => {
    const parameters = participantUpdateParametersFromArgs(before, request);
    return { id: randomUUID(), tool: 'update_participant', tier: 3, summary: 'Update the selected participant.', parameters, before,
      after: participantUpdateAfter(before, parameters), expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = participantCard(before);
    const { reply } = await run(card, updateParticipantDefinition, args, { participantUpdateSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another container', () => participantCard(selection({ container_id: OTHER_ID }))],
    ['another participant', () => participantCard(selection({}, { participant_id: OTHER_ID }))],
    ['a different version', () => participantCard(selection({ container_updated_at: '2026-11-26T10:30:00.000000+00:00' }))],
    ['a different change than requested', (before) => participantCard(before, { money_enabled: true, role: 'Boss' })],
  ])('rejects a card for %s', async (_label, build) => {
    const before = selection();
    await expect(run(build(before), updateParticipantDefinition, args, { participantUpdateSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Update them' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, updateParticipantDefinition], create: jest.fn(), participantUpdateSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_participant_update).toEqual(before);
  });
});

describe('set_target', () => {
  const PARTICIPANT_ID = '55555555-5555-4555-8555-555555555555';
  const T = '2026-11-26T10:00:00.123456+00:00';
  const selection = (changes = {}, current = { target_id: OTHER_ID, target_amount: 5000, target_currency: 'NGN', due_date: null, set_at: T }) => ({
    workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin', workspace_base_currency: 'NGN',
    container_id: CONTAINER_ID, container_name: 'Wedding', container_type: 'event', container_status: 'active', enable_money: true,
    container_updated_at: T,
    participant: { participant_id: PARTICIPANT_ID, workspace_member_id: OTHER_ID, display_name: 'Chika', selected_member_role: 'member',
      selected_member_proxy: false, money_enabled: true },
    current_target: current, generated_cycle_target_count: 0, ...changes });
  const args = { amount: 7000 };
  const targetCard = (before, request = args) => {
    const parameters = targetSetParametersFromArgs(before, request);
    return { id: randomUUID(), tool: 'set_target', tier: 4, summary: TARGET_SET_SUMMARY, parameters, before,
      after: targetSetAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = targetCard(before);
    const { reply } = await run(card, setTargetDefinition, args, { targetSetSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another container', () => targetCard(selection({ container_id: OTHER_ID }))],
    ['another participant', () => targetCard({ ...selection(), participant: { ...selection().participant, participant_id: OTHER_ID } })],
    ['a different stored target', () => targetCard(selection({}, null))],
    ['a different cycle-target count', () => targetCard(selection({ generated_cycle_target_count: 2 }))],
    ['a different amount than requested', (before) => targetCard(before, { amount: 9000 })],
  ])('rejects a card for %s', async (_label, build) => {
    const before = selection();
    await expect(run(build(before), setTargetDefinition, args, { targetSetSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Set their target' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, setTargetDefinition], create: jest.fn(), targetSetSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_participant_target).toEqual(before);
  });
});

describe('override_cycle', () => {
  const PARTICIPANT_ID = '55555555-5555-4555-8555-555555555555';
  const CYCLE_ID = '66666666-6666-4666-8666-666666666666';
  const T = '2026-11-26T10:00:00.123456+00:00';
  const selection = (changes = {}, cycle = {}, participant = {}) => ({
    workspace_id: WORKSPACE_ID, actor_member_id: MEMBER_ID, member_role: 'admin', workspace_base_currency: 'NGN',
    container_id: CONTAINER_ID, container_name: 'Pool', container_type: 'recurring', container_status: 'active', container_updated_at: T,
    cycle: { cycle_id: CYCLE_ID, cycle_number: 4, cycle_start: '2026-11-01', cycle_end: '2026-11-30', status: 'open', paid_entry_count: 0, ...cycle },
    participant: participant === null ? null : { participant_id: PARTICIPANT_ID, workspace_member_id: OTHER_ID, display_name: 'Chika',
      selected_member_role: 'member', selected_member_proxy: false, money_enabled: true, paid_entry_count: 0,
      current_target: { target_id: '77777777-7777-4777-8777-777777777777', target_amount: 5000, target_currency: 'NGN', due_date: '2026-11-30', set_at: T },
      ...participant },
    ...changes });
  const args = { override_type: 'adjust_target', amount: 7000, reason: 'Pay rise' };
  const overrideCard = (before, request = args) => {
    const parameters = cycleOverrideParametersFromArgs(before, request);
    return { id: randomUUID(), tool: 'override_cycle', tier: 4, summary: CYCLE_OVERRIDE_SUMMARY, parameters, before,
      after: cycleOverrideAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = overrideCard(before);
    const { reply } = await run(card, overrideCycleDefinition, args, { cycleOverrideSelection: before });
    expect(reply.proposal).toEqual(card);
    const pausing = selection({}, {}, null);
    const pause = overrideCard(pausing, { override_type: 'pause_pool', reason: 'Holiday' });
    const paused = await run(pause, overrideCycleDefinition, { override_type: 'pause_pool', reason: 'Holiday' }, { cycleOverrideSelection: pausing });
    expect(paused.reply.proposal).toEqual(pause);
  });

  it.each([
    ['another container', () => overrideCard(selection({ container_id: OTHER_ID }))],
    ['another cycle', () => overrideCard(selection({}, { cycle_id: OTHER_ID }))],
    ['a different cycle status', () => overrideCard(selection({}, { status: 'upcoming' }))],
    ['different paid counts', () => overrideCard(selection({}, { paid_entry_count: 2 }))],
    ['another participant', () => overrideCard(selection({}, {}, { participant_id: OTHER_ID }))],
    ['a different stored cycle target', () => overrideCard(selection({}, {}, { current_target: { target_id: OTHER_ID, target_amount: 4000,
      target_currency: 'NGN', due_date: null, set_at: T } }))],
    ['a different amount than requested', (before) => overrideCard(before, { ...args, amount: 9000 })],
    ['a different reason than requested', (before) => overrideCard(before, { ...args, reason: 'Something else' })],
    ['a different override type than requested', (before) => overrideCard(before, { override_type: 'skip_member', reason: 'Pay rise' })],
  ])('rejects a card for %s', async (_label, build) => {
    const before = selection();
    await expect(run(build(before), overrideCycleDefinition, args, { cycleOverrideSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Adjust their cycle target' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, overrideCycleDefinition], create: jest.fn(), cycleOverrideSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_cycle_override).toEqual(before);
  });
});

describe('bulk_create_tasks', () => {
  const A = bulk.MEMBER_A;
  const B = bulk.MEMBER_B;
  const selection = (changes = {}) => bulk.bulkContext({ assignees: [bulk.assignee(A), bulk.assignee(B)], ...changes });
  const args = { tasks: [{ title: 'Buy groceries', assignee_id: A }, { title: 'Book venue', assignee_id: B, due_date: '2099-03-01' }, { title: 'Clean up' }] };
  const bulkCard = (before, request = args) => {
    const parameters = taskBulkParametersFromArgs(before, request);
    const id = randomUUID();
    return { id, tool: 'bulk_create_tasks', tier: 3, summary: TASK_BULK_SUMMARY, parameters, before,
      after: taskBulkAfter(before, parameters, id), expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = bulkCard(before);
    const { reply } = await run(card, bulkCreateTasksDefinition, args, { taskBulkCreationSelection: before });
    expect(reply.proposal).toEqual(card);
  });

  it.each([
    ['another container', () => bulkCard(selection({ container_id: OTHER_ID }), { tasks: [{ title: 'Buy groceries' }] })],
    ['a different version', () => bulkCard(selection({ container_updated_at: '2026-11-26T10:30:00.000000+00:00' }))],
    ['different assignees than requested', (before) => bulkCard(before, { tasks: [{ title: 'Buy groceries', assignee_id: B }, args.tasks[1], args.tasks[2]] })],
    ['different dates than requested', (before) => bulkCard(before, { tasks: [args.tasks[0], { ...args.tasks[1], due_date: '2099-03-02' }, args.tasks[2]] })],
    ['an omitted task', (before) => bulkCard(before, { tasks: args.tasks.slice(0, 2) })],
    ['an added task', (before) => bulkCard(before, { tasks: [...args.tasks, { title: 'Extra' }] })],
    ['reordered tasks', (before) => bulkCard(before, { tasks: [args.tasks[1], args.tasks[0], args.tasks[2]] })],
  ])('rejects a card for %s', async (_label, build) => {
    const before = selection();
    await expect(run(build(before), bulkCreateTasksDefinition, args, { taskBulkCreationSelection: before })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection has a different assignee set', async () => {
    const before = selection();
    const card = bulkCard(before);
    await expect(run(card, bulkCreateTasksDefinition, args, { taskBulkCreationSelection: selection({ assignees: [bulk.assignee(A)] }) }))
      .rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Create tasks' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, bulkCreateTasksDefinition], create: jest.fn(), taskBulkCreationSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_task_bulk_creation).toEqual(before);
  });
});

describe('override_task_status', () => {
  const args = { status: 'completed', note: 'All collected' };
  const selection = (task = {}, changes = {}) => statusH.overrideContext(task, changes);
  const statusCard = (before, request = args) => {
    const parameters = taskStatusOverrideParametersFromArgs(before, request);
    return { id: randomUUID(), tool: 'override_task_status', tier: 4, summary: TASK_STATUS_OVERRIDE_SUMMARY, parameters, before,
      after: taskStatusOverrideAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = statusCard(before);
    const { reply } = await run(card, overrideTaskStatusDefinition, args, { taskStatusOverrideSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to apply the task status override.');
  });

  it.each([
    ['another task', () => statusCard(selection({ task_id: OTHER_ID }))],
    ['a different stored status', () => statusCard(selection({ status: 'pending' }))],
    ['a different task version', () => statusCard(selection({ updated_at: '2026-12-02T09:30:00.000Z' }))],
    ['a different proof count', () => statusCard(selection({ proof_count: 3 }))],
    ['a different stored confirmation', () => statusCard(selection({ admin_note: 'confirmed' }))],
    ['another container', () => { const other = selection(); other.container.container_id = OTHER_ID; return statusCard(other); }],
    ['a different container version', () => { const other = selection(); other.container.updated_at = '2026-12-02T09:30:00.000Z'; return statusCard(other); }],
    ['a different status than requested', (before) => statusCard(before, { status: 'cancelled', note: 'All collected' })],
    ['a different note than requested', (before) => statusCard(before, { status: 'completed', note: 'Something else' })],
    ['an omitted note when one was requested', (before) => statusCard(before, { status: 'completed' })],
  ])('rejects a card for %s', async (_label, build) => {
    const before = selection();
    await expect(run(build(before), overrideTaskStatusDefinition, args, { taskStatusOverrideSelection: before })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const before = selection();
    const card = statusCard(before);
    await expect(run(card, overrideTaskStatusDefinition, args, { taskStatusOverrideSelection: selection({ title: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Mark the task completed' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, overrideTaskStatusDefinition], create: jest.fn(), taskStatusOverrideSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_task_status_override).toEqual(before);
  });
});

describe('complete_container', () => {
  const args = { outcome_details: 'Raised 4,000' };
  const selection = (container = {}, effects = {}) => completionH.completionContext(container, effects);
  const completionCard = (before, request = args) => {
    const id = randomUUID();
    const parameters = containerCompletionParametersFromArgs(before, request);
    return { id, tool: 'complete_container', tier: 4, summary: CONTAINER_COMPLETION_SUMMARY, parameters, before,
      after: containerCompletionAfter(before, parameters, id), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection and the model request', async () => {
    const before = selection();
    const card = completionCard(before);
    const { reply } = await run(card, completeContainerDefinition, args, { containerCompletionSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to complete the container.');
  });

  it('accepts a request without outcome details', async () => {
    const before = selection();
    const card = completionCard(before, {});
    const { reply } = await run(card, completeContainerDefinition, {}, { containerCompletionSelection: before });
    expect(reply.proposal.parameters.outcome_details).toBeNull();
  });

  it.each([
    ['another container', () => completionCard(selection({ container_id: OTHER_ID }))],
    ['a different container name', () => completionCard(selection({ name: 'Renamed' }))],
    ['a different container version', () => completionCard(selection({ updated_at: '2026-12-02T09:30:00.000Z' }))],
    ['a different type', () => completionCard(selection({ container_type: 'recurring' }))],
    ['different participant counts', () => completionCard(selection({}, { participant_count: 9 }))],
    ['different open task counts', () => completionCard(selection({}, { open_task_count: 0 }))],
    ['different unsettled entry counts', () => completionCard(selection({}, { unsettled_entry_count: 4 }))],
    ['different outcome details than requested', (before) => completionCard(before, { outcome_details: 'Something else' })],
    ['omitted outcome details when some were requested', (before) => completionCard(before, {})],
    ['outcome details that were never requested', (before) => completionCard(before, { outcome_details: 'Invented' })],
  ])('rejects a card for %s', async (label, build) => {
    const before = selection();
    const request = label === 'outcome details that were never requested' ? {} : args;
    await expect(run(build(before), completeContainerDefinition, request, { containerCompletionSelection: before })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const before = selection();
    const card = completionCard(before);
    await expect(run(card, completeContainerDefinition, args, { containerCompletionSelection: selection({ name: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Complete the container' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, completeContainerDefinition], create: jest.fn(), containerCompletionSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_container_completion).toEqual(before);
  });
});

describe('delete_container', () => {
  const selection = (container = {}, effects = {}) => deletionH.deletionContext(container, effects);
  const deletionCard = (before) => {
    const parameters = containerDeletionParametersFromArgs(before, {});
    return { id: randomUUID(), tool: 'delete_container', tier: 4, summary: CONTAINER_DELETION_SUMMARY, parameters, before,
      after: containerDeletionAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection', async () => {
    const before = selection();
    const card = deletionCard(before);
    const { reply } = await run(card, deleteContainerDefinition, {}, { containerDeletionSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to delete the container.');
  });

  it.each([
    ['another container', () => deletionCard(selection({ container_id: OTHER_ID }))],
    ['a different container name', () => deletionCard(selection({ name: 'Renamed' }))],
    ['a different container version', () => deletionCard(selection({ updated_at: '2026-12-02T09:30:00.000Z' }))],
    ['a different status', () => deletionCard(selection({ status: 'archived' }))],
    ['different participant counts', () => deletionCard(selection({}, { participant_count: 9 }))],
    ['different task counts', () => deletionCard(selection({}, { task_count: 0 }))],
    ['different ledger entry counts', () => deletionCard(selection({}, { ledger_entry_count: 1 }))],
    ['different unsettled entry counts', () => deletionCard(selection({}, { unsettled_entry_count: 5 }))],
  ])('rejects a card for %s', async (_label, build) => {
    await expect(run(build(), deleteContainerDefinition, {}, { containerDeletionSelection: selection() })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const card = deletionCard(selection());
    await expect(run(card, deleteContainerDefinition, {}, { containerDeletionSelection: selection({ name: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('rejects any model-supplied argument', async () => {
    const before = selection();
    await expect(run(deletionCard(before), deleteContainerDefinition, { force: true }, { containerDeletionSelection: before })).rejects.toBeDefined();
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Delete the container' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, deleteContainerDefinition], create: jest.fn(), containerDeletionSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_container_deletion).toEqual(before);
  });
});

describe('remove_participant', () => {
  const selection = (container = {}, participant = {}, effects = {}) => removalH.removalContext(container, participant, effects);
  const removalCard = (before) => {
    const parameters = participantRemovalParametersFromArgs(before, {});
    return { id: randomUUID(), tool: 'remove_participant', tier: 4, summary: PARTICIPANT_REMOVAL_SUMMARY, parameters, before,
      after: participantRemovalAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection', async () => {
    const before = selection();
    const card = removalCard(before);
    const { reply } = await run(card, removeParticipantDefinition, {}, { participantRemovalSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to remove the participant.');
  });

  it.each([
    ['another container', () => removalCard(selection({ container_id: OTHER_ID }))],
    ['another participant', () => removalCard(selection({}, { participant_id: OTHER_ID }))],
    ['another member', () => removalCard(selection({}, { workspace_member_id: OTHER_ID }))],
    ['a different display name', () => removalCard(selection({}, { display_name: 'Renamed' }))],
    ['a different role', () => removalCard(selection({}, { role: 'Chair' }))],
    ['different tracking flags', () => removalCard(selection({}, { money_enabled: false }))],
    ['a different container version', () => removalCard(selection({ updated_at: '2026-12-02T09:30:00.000Z' }))],
    ['different unsettled entry counts', () => removalCard(selection({}, {}, { unsettled_entry_count: 5 }))],
    ['different open task counts', () => removalCard(selection({}, {}, { open_task_count: 0 }))],
    ['different target history counts', () => removalCard(selection({}, {}, { target_count: 9 }))],
    ['different carry-forward counts', () => removalCard(selection({}, {}, { carry_forward_count: 0 }))],
  ])('rejects a card for %s', async (_label, build) => {
    await expect(run(build(), removeParticipantDefinition, {}, { participantRemovalSelection: selection() })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const card = removalCard(selection());
    await expect(run(card, removeParticipantDefinition, {}, { participantRemovalSelection: selection({}, { display_name: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('rejects any model-supplied argument', async () => {
    const before = selection();
    for (const args of [{ force: true }, { participant_id: OTHER_ID }, { container_id: OTHER_ID }]) {
      await expect(run(removalCard(before), removeParticipantDefinition, args, { participantRemovalSelection: before })).rejects.toBeDefined();
    }
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Remove the participant' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, removeParticipantDefinition], create: jest.fn(), participantRemovalSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_participant_removal).toEqual(before);
  });
});

describe('delete_member', () => {
  const selection = (member = {}, effects = {}, changes = {}) => memberH.deletionContext(member, effects, changes);
  const deletionCard = (before) => {
    const parameters = memberDeletionParametersFromArgs(before, {});
    return { id: randomUUID(), tool: 'delete_member', tier: 4, summary: MEMBER_DELETION_SUMMARY, parameters, before,
      after: memberDeletionAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection', async () => {
    const before = selection();
    const card = deletionCard(before);
    const { reply } = await run(card, deleteMemberDefinition, {}, { memberDeletionSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to remove the member.');
  });

  it.each([
    ['another member', () => deletionCard(selection({ member_id: OTHER_ID }))],
    ['a different display name', () => deletionCard(selection({ display_name: 'Renamed' }))],
    ['a different role', () => deletionCard(selection({ role: 'admin' }))],
    ['a different active state', () => deletionCard(selection({ is_active: false }))],
    ['a different proxy flag', () => deletionCard(selection({ is_proxy: true }))],
    ['a different linked-account flag', () => deletionCard(selection({ has_linked_account: false }))],
    ['a different member version', () => deletionCard(selection({ updated_at: '2026-12-02T09:30:00.000Z' }))],
    ['different participation counts', () => deletionCard(selection({}, { participation_count: 0 }))],
    ['different open task counts', () => deletionCard(selection({}, { open_task_count: 0 }))],
    ['different unsettled entry counts', () => deletionCard(selection({}, { unsettled_entry_count: 5 }))],
    ['different paid entry counts', () => deletionCard(selection({}, { paid_entry_count: 0 }))],
    ['different managed proxy counts', () => deletionCard(selection({}, { managed_proxy_count: 7 }))],
    ['a different other-admin count', () => deletionCard(selection({}, { other_active_admin_count: 9 }))],
  ])('rejects a card for %s', async (_label, build) => {
    await expect(run(build(), deleteMemberDefinition, {}, { memberDeletionSelection: selection() })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const card = deletionCard(selection());
    await expect(run(card, deleteMemberDefinition, {}, { memberDeletionSelection: selection({ display_name: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('rejects any model-supplied argument', async () => {
    const before = selection();
    for (const args of [{ force: true }, { hard_delete: true }, { member_id: OTHER_ID }, { role: 'member' }]) {
      await expect(run(deletionCard(before), deleteMemberDefinition, args, { memberDeletionSelection: before })).rejects.toBeDefined();
    }
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Remove the member' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, deleteMemberDefinition], create: jest.fn(), memberDeletionSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_member_deletion).toEqual(before);
  });
});

describe('delete_task', () => {
  const selection = (container = {}, task = {}, effects = {}, changes = {}) => taskH.deletionContext(container, task, effects, changes);
  const deletionCard = (before) => {
    const parameters = taskDeletionParametersFromArgs(before, {});
    return { id: randomUUID(), tool: 'delete_task', tier: 4, summary: TASK_DELETION_SUMMARY, parameters, before,
      after: taskDeletionAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection', async () => {
    const before = selection();
    const card = deletionCard(before);
    const { reply } = await run(card, deleteTaskDefinition, {}, { taskDeletionSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to delete the task.');
  });

  it.each([
    ['another container', () => deletionCard(selection({ container_id: OTHER_ID }))],
    ['a different container name', () => deletionCard(selection({ name: 'Renamed' }))],
    ['a different container status', () => deletionCard(selection({ status: 'completed' }))],
    ['another task', () => deletionCard(selection({}, { task_id: OTHER_ID }))],
    ['a different title', () => deletionCard(selection({}, { title: 'Renamed' }))],
    ['a different assignee', () => deletionCard(selection({}, { assigned_to: null }))],
    ['a different status', () => deletionCard(selection({}, { status: 'completed' }))],
    ['a different due date', () => deletionCard(selection({}, { due_date: '2026-12-30' }))],
    ['a different completion', () => deletionCard(selection({}, { completed_at: '2026-12-01T10:00:00.000Z' }))],
    ['a different confirmation', () => deletionCard(selection({}, { admin_confirmed_at: '2026-12-01T10:00:00.000Z' }))],
    ['a different task version', () => deletionCard(selection({}, { updated_at: '2026-12-02T09:30:00.000Z' }))],
    ['a different attachment count', () => deletionCard(selection({}, {}, { attachment_count: 0 }))],
  ])('rejects a card for %s', async (_label, build) => {
    await expect(run(build(), deleteTaskDefinition, {}, { taskDeletionSelection: selection() })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const card = deletionCard(selection());
    await expect(run(card, deleteTaskDefinition, {}, { taskDeletionSelection: selection({}, { title: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('rejects any model-supplied argument', async () => {
    const before = selection();
    for (const args of [{ force: true }, { hard_delete: true }, { task_id: OTHER_ID }, { container_id: OTHER_ID }, { delete_files: true }]) {
      await expect(run(deletionCard(before), deleteTaskDefinition, args, { taskDeletionSelection: before })).rejects.toBeDefined();
    }
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Delete the task' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, deleteTaskDefinition], create: jest.fn(), taskDeletionSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_task_deletion).toEqual(before);
  });
});

describe('delete_milestone', () => {
  const selection = (milestone = {}, changes = {}) => milestoneH.deletionContext(milestone, changes);
  const deletionCard = (before) => {
    const parameters = milestoneDeletionParametersFromArgs(before, {});
    return { id: randomUUID(), tool: 'delete_milestone', tier: 4, summary: MILESTONE_DELETION_SUMMARY, parameters, before,
      after: milestoneDeletionAfter(before, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: expires() };
  };

  it('returns the card only when it matches the selection', async () => {
    const before = selection();
    const card = deletionCard(before);
    const { reply } = await run(card, deleteMilestoneDefinition, {}, { milestoneDeletionSelection: before });
    expect(reply.proposal).toEqual(card);
    expect(reply.text).toBe('Review the proposal. Approve it, then use the separate typed confirmation control to delete the milestone.');
  });

  it.each([
    ['another milestone', () => deletionCard(selection({ milestone_id: OTHER_ID }))],
    ['a different title', () => deletionCard(selection({ title: 'Renamed' }))],
    ['a different date', () => deletionCard(selection({ milestone_date: '2026-09-13' }))],
    ['a different type', () => deletionCard(selection({ milestone_type: 'custom' }))],
    ['a different creation time', () => deletionCard(selection({ created_at: '2026-10-02T09:00:00.000Z' }))],
    ['a different milestone version', () => deletionCard(selection({ updated_at: '2026-12-02T09:30:00.000Z' }))],
  ])('rejects a card for %s', async (_label, build) => {
    await expect(run(build(), deleteMilestoneDefinition, {}, { milestoneDeletionSelection: selection() })).rejects.toBeDefined();
  });

  it('rejects a card when the current selection differs from the card', async () => {
    const card = deletionCard(selection());
    await expect(run(card, deleteMilestoneDefinition, {}, { milestoneDeletionSelection: selection({ title: 'Renamed' }) })).rejects.toBeDefined();
  });

  it('rejects any model-supplied argument', async () => {
    const before = selection();
    for (const args of [{ force: true }, { hard_delete: true }, { milestone_id: OTHER_ID }, { delete_photos: true }]) {
      await expect(run(deletionCard(before), deleteMilestoneDefinition, args, { milestoneDeletionSelection: before })).rejects.toBeDefined();
    }
  });

  it('offers the selection to the model in get_my_context', async () => {
    const before = selection();
    const chat = jest.fn().mockResolvedValueOnce({ text: 'ok' });
    await runReadTurnWithHistory({ data: { message: 'Delete the milestone' }, context: admin, provider: { chat },
      proposalSupport: { definitions: [markAllNotificationsReadDefinition, deleteMilestoneDefinition], create: jest.fn(), milestoneDeletionSelection: before } });
    const toolMessage = chat.mock.calls[0][0].messages.find((m) => m.role === 'tool');
    expect(JSON.parse(toolMessage.content).data.selected_milestone_deletion).toEqual(before);
  });
});
