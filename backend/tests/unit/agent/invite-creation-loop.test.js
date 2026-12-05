jest.mock('../../../src/services/invite.service', () => ({}));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { createInviteDefinition } = require('../../../src/agent/services/invite-creation-proposal.service');
const { CREATE_INVITE_SUMMARY, inviteCreationPlan } = require('../../../src/agent/validators/proposal.validator');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, inviteCreationContext } = require('../../helpers/agent-invite-group-t4');

const call = (args = {}) => ({ id: 'call_1', name: 'create_invite', arguments: JSON.stringify(args) });
const model = (...replies) => { const chat = jest.fn(); for (const reply of replies) chat.mockResolvedValueOnce(reply); return { chat }; };
const card = (selection = inviteCreationContext()) => ({ id: randomUUID(), tool: 'create_invite', tier: 3, summary: CREATE_INVITE_SUMMARY, parameters: {},
  before: selection, after: inviteCreationPlan(selection), expires_at: new Date(Date.now() + 60000).toISOString() });
const support = () => ({ definitions: [createInviteDefinition], inviteCreationSelection: inviteCreationContext(), create: jest.fn().mockResolvedValue(card()) });
const run = (provider, options = {}) => runReadTurnWithHistory({ data: { message: 'Create an invite link.' }, context: adminContext(), provider, ...options });

it('shows the selection as untrusted data, tells the model it never sees the link, and pauses on the exact card', async () => {
  const provider = model({ text: 'Done.', toolCalls: [call()] });
  const result = await run(provider, { proposalSupport: support() });
  const { messages, tools } = provider.chat.mock.calls[0][0];
  expect(tools.map((t) => t.name)).toContain('create_invite');
  expect(messages[0].content).toContain('You never see, receive or can repeat the link');
  expect(JSON.parse(messages.at(-1).content)).toMatchObject({ kind: 'untrusted_tool_result', data: { selected_invite_creation: inviteCreationContext() } });
  expect(result.reply.proposal).toMatchObject({ tool: 'create_invite', tier: 3 });
});

it('rejects an offered tool with no selection', async () => {
  const provider = model({ toolCalls: [call()] });
  await expect(run(provider, { proposalSupport: { definitions: [createInviteDefinition], create: jest.fn() } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
});

it.each([{ actor_member_id: OTHER_ID }, { workspace_id: OTHER_ID }, { member_role: 'member' }, { validity_days: 30 }, { token: 'PRIVATE' }])(
  'rejects an invalid selection %j before calling the model', async (changes) => {
    const provider = model({ toolCalls: [call()] });
    const proposals = support();
    proposals.inviteCreationSelection = { ...inviteCreationContext(), ...changes };
    await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(provider.chat).not.toHaveBeenCalled();
    expect(proposals.create).not.toHaveBeenCalled();
  });

it.each(['expires_in_days', 'token', 'invite_url', 'workspace_id'])('rejects model argument %s before requesting a card', async (field) => {
  const proposals = support();
  await expect(run(model({ toolCalls: [call({ [field]: 'x' })] }), { proposalSupport: proposals })).rejects.toBeDefined();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects a returned card whose before differs from the selection', async () => {
  const proposals = support();
  proposals.create.mockResolvedValue(card(inviteCreationContext({ actor_member_id: OTHER_ID })));
  await expect(run(model({ toolCalls: [call()] }), { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});
