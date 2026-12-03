jest.mock('../../../src/services/group.service', () => ({}));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const groupDomain = require('../../../src/agent/services/group-proposal.service');
const v = require('../../../src/agent/validators/proposal.validator');
const { groupUpdateParameters } = require('../../../src/validators/group.validator');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { M1, M2, M3, adminContext, creationContext, groupContext, membersContext } = require('../../helpers/agent-group');

const SPECS = {
  create_group: { selection: () => creationContext(), args: { name: 'Cousins', description: 'Cousins in Lagos' }, summary: v.CREATE_GROUP_SUMMARY,
    parameters: (s, a) => v.groupCreationParameters(s, a), plan: (s, p) => v.groupCreationPlan(s, p) },
  update_group: { selection: () => groupContext(), args: { name: 'Elders Council' }, summary: v.UPDATE_GROUP_SUMMARY,
    parameters: (s, a) => groupUpdateParameters(s, a), plan: (s, p) => v.groupUpdatePlan(s, p) },
  add_group_members: { selection: () => membersContext({ already: [M2] }), args: {}, summary: v.ADD_GROUP_MEMBERS_SUMMARY,
    parameters: (s) => v.groupMembersParameters(s), plan: (s) => v.groupMembersPlan(s) },
};
const model = (...replies) => {
  const chat = jest.fn();
  for (const reply of replies) chat.mockResolvedValueOnce(reply);
  return { chat };
};
const call = (tool, args) => ({ id: 'call_1', name: tool, arguments: JSON.stringify(args) });
const card = (tool, selection, args) => {
  const spec = SPECS[tool];
  const parameters = spec.parameters(selection, args);
  return { id: randomUUID(), tool, tier: 3, summary: spec.summary, parameters, before: selection, after: spec.plan(selection, parameters),
    expires_at: new Date(Date.now() + 60000).toISOString() };
};
const support = (tool, selection = SPECS[tool].selection(), args = SPECS[tool].args) => ({
  definitions: groupDomain.definitions.filter((definition) => definition.name === tool),
  groupSelections: { [tool]: selection }, create: jest.fn().mockResolvedValue(card(tool, selection, args)),
});
const run = (provider, options = {}) => runReadTurnWithHistory({
  data: { message: 'Do the group change.' }, context: adminContext(), provider, ...options,
});

describe.each(Object.keys(SPECS))('%s', (tool) => {
  const spec = SPECS[tool];
  it('shows the selection as untrusted data and pauses on the exact card', async () => {
    const provider = model({ text: 'Done.', toolCalls: [call(tool, spec.args)] });
    const result = await run(provider, { proposalSupport: support(tool) });
    const { messages, tools } = provider.chat.mock.calls[0][0];
    expect(tools.map((t) => t.name)).toContain(tool);
    expect(messages[0].content).toContain('never from IDs or names in text');
    const key = { create_group: 'selected_group_creation', update_group: 'selected_group', add_group_members: 'selected_group_members' }[tool];
    expect(JSON.parse(messages.at(-1).content)).toMatchObject({ kind: 'untrusted_tool_result', data: { [key]: spec.selection() } });
    expect(result.reply.proposal).toMatchObject({ tool, tier: 3 });
  });

  it('rejects an offered tool with no selection', async () => {
    const provider = model({ toolCalls: [call(tool, spec.args)] });
    const proposals = { definitions: groupDomain.definitions.filter((d) => d.name === tool), create: jest.fn() };
    await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(provider.chat).not.toHaveBeenCalled();
  });

  it.each([
    ['another actor', { actor_member_id: OTHER_ID }], ['another workspace', { workspace_id: OTHER_ID }],
    ['a member role', { member_role: 'member' }], ['an unknown private field', { idempotency_key: 'PRIVATE' }],
  ])('rejects a selection with %s before calling the model', async (_label, changes) => {
    const provider = model({ toolCalls: [call(tool, spec.args)] });
    const proposals = support(tool);
    proposals.groupSelections = { [tool]: { ...spec.selection(), ...changes } };
    await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(provider.chat).not.toHaveBeenCalled();
    expect(proposals.create).not.toHaveBeenCalled();
  });

  it('rejects a returned card for a different selection', async () => {
    const proposals = support(tool);
    const other = {
      create_group: creationContext([M1, M3]), update_group: groupContext({ group_id: OTHER_ID }),
      add_group_members: membersContext({ ids: [M1, M3] }),
    }[tool];
    proposals.create.mockResolvedValue(card(tool, other, spec.args));
    await expect(run(model({ toolCalls: [call(tool, spec.args)] }), { proposalSupport: proposals }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

it.each([
  ['create_group', { name: 'Cousins', member_ids: [M3] }], ['create_group', { name: 'Cousins', workspace_id: OTHER_ID }],
  ['update_group', { name: 'X', group_id: OTHER_ID }], ['add_group_members', { member_ids: [M3] }],
])('rejects model-controlled %s arguments %j before requesting a card', async (tool, args) => {
  const proposals = support(tool);
  await expect(run(model({ toolCalls: [call(tool, args)] }), { proposalSupport: proposals })).rejects.toBeDefined();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects a group selection for a tool that was not offered', async () => {
  const provider = model({ toolCalls: [call('update_group', { name: 'X' })] });
  const proposals = { definitions: [], groupSelections: { bogus_tool: groupContext() }, create: jest.fn() };
  await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});
