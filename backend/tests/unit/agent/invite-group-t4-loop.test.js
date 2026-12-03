jest.mock('../../../src/services/invite.service', () => ({}));
jest.mock('../../../src/services/group.service', () => ({}));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { revokeInviteDefinition } = require('../../../src/agent/services/invite-proposal.service');
const { deleteGroupDefinition } = require('../../../src/agent/services/group-deletion-proposal.service');
const v = require('../../../src/agent/validators/proposal.validator');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, groupContext, inviteContext } = require('../../helpers/agent-invite-group-t4');

const SPECS = {
  revoke_invite: { definition: revokeInviteDefinition, key: 'inviteSelection', field: 'selected_invite', summary: v.REVOKE_INVITE_SUMMARY,
    ctx: () => inviteContext(), other: () => inviteContext({ invite_id: OTHER_ID }), params: (s) => v.inviteRevocationParametersFromSelection(s),
    plan: (s) => v.inviteRevocationPlan(s), invalid: [{ status: 'used' }, { actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }, { token: 'PRIVATE' }] },
  delete_group: { definition: deleteGroupDefinition, key: 'groupDeletionSelection', field: 'selected_group_deletion', summary: v.DELETE_GROUP_SUMMARY,
    ctx: () => groupContext(), other: () => groupContext({ group_id: OTHER_ID }), params: (s) => v.groupDeletionParametersFromSelection(s),
    plan: (s) => v.groupDeletionPlan(s), invalid: [{ actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }, { idempotency_key: 'PRIVATE' }] },
};
const model = (...replies) => { const chat = jest.fn(); for (const reply of replies) chat.mockResolvedValueOnce(reply); return { chat }; };
const call = (tool, args = {}) => ({ id: 'call_1', name: tool, arguments: JSON.stringify(args) });
const card = (tool, selection) => {
  const spec = SPECS[tool];
  return { id: randomUUID(), tool, tier: 4, summary: spec.summary, parameters: spec.params(selection), before: selection, after: spec.plan(selection),
    secondary_confirmation: { method: 'typed', phrase: 'confirm' }, expires_at: new Date(Date.now() + 60000).toISOString() };
};
const support = (tool) => { const spec = SPECS[tool]; return { definitions: [spec.definition], [spec.key]: spec.ctx(), create: jest.fn().mockResolvedValue(card(tool, spec.ctx())) }; };
const run = (provider, options = {}) => runReadTurnWithHistory({ data: { message: 'Do it.' }, context: adminContext(), provider, ...options });

describe.each(Object.keys(SPECS))('%s', (tool) => {
  const spec = SPECS[tool];
  it('shows the selection as untrusted data and pauses on the exact card', async () => {
    const provider = model({ text: 'Done.', toolCalls: [call(tool)] });
    const result = await run(provider, { proposalSupport: support(tool) });
    const { messages, tools } = provider.chat.mock.calls[0][0];
    expect(tools.map((t) => t.name)).toContain(tool);
    expect(messages[0].content).toContain('separate typed confirmation control');
    expect(JSON.parse(messages.at(-1).content)).toMatchObject({ kind: 'untrusted_tool_result', data: { [spec.field]: spec.ctx() } });
    expect(result.reply.proposal).toMatchObject({ tool, tier: 4 });
  });

  it('rejects an offered tool with no selection', async () => {
    const provider = model({ toolCalls: [call(tool)] });
    await expect(run(provider, { proposalSupport: { definitions: [spec.definition], create: jest.fn() } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(provider.chat).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2, 3])('rejects an invalid selection variant %i before calling the model', async (index) => {
    const changes = spec.invalid[index];
    const provider = model({ toolCalls: [call(tool)] });
    const proposals = support(tool);
    proposals[spec.key] = { ...spec.ctx(), ...changes };
    await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(provider.chat).not.toHaveBeenCalled();
    expect(proposals.create).not.toHaveBeenCalled();
  });

  it.each(['force', 'invite_id', 'group_id', 'token'])('rejects model argument %s before requesting a card', async (field) => {
    const proposals = support(tool);
    await expect(run(model({ toolCalls: [call(tool, { [field]: OTHER_ID })] }), { proposalSupport: proposals })).rejects.toBeDefined();
    expect(proposals.create).not.toHaveBeenCalled();
  });

  it('rejects a returned card for a different target than the selection', async () => {
    const proposals = support(tool);
    proposals.create.mockResolvedValue(card(tool, spec.other()));
    await expect(run(model({ toolCalls: [call(tool)] }), { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
