jest.mock('../../../src/services/ledger.service', () => ({ getOnBehalfContext: jest.fn(), createReviewedOnBehalfEntry: jest.fn() }));

const { randomUUID } = require('crypto');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { recordContributionForMemberDefinition } = require('../../../src/agent/services/ledger-on-behalf-proposal.service');
const v = require('../../../src/agent/validators/proposal.validator');
const ledger = require('../../../src/services/ledger.service');
const { OTHER_ID } = require('../../helpers/agent-proposal');
const { adminContext, onBehalfContext, onBehalfArguments } = require('../../helpers/agent-on-behalf');

const call = (args = onBehalfArguments()) => ({ id: 'call_1', name: 'record_contribution_for_member', arguments: JSON.stringify(args) });
const model = (...replies) => { const chat = jest.fn(); for (const reply of replies) chat.mockResolvedValueOnce(reply); return { chat }; };
const card = (selection = onBehalfContext(), args = onBehalfArguments()) => {
  const parameters = v.onBehalfParametersFromArgs(selection, args);
  return { id: randomUUID(), tool: 'record_contribution_for_member', tier: 4, summary: v.RECORD_FOR_MEMBER_SUMMARY, parameters, before: selection,
    after: v.onBehalfPlan(selection, parameters), secondary_confirmation: { method: 'typed', phrase: 'confirm' },
    expires_at: new Date(Date.now() + 60000).toISOString() };
};
const support = (selection = onBehalfContext()) => ({ definitions: [recordContributionForMemberDefinition], onBehalfSelection: selection,
  create: jest.fn().mockResolvedValue(card(selection)) });
const run = (provider, options = {}) => runReadTurnWithHistory({ data: { message: 'Record 2500 cash for them.' }, context: adminContext(), provider, ...options });

beforeEach(() => { jest.clearAllMocks(); });

it.each([[false], [true]])('shows the selected member as untrusted data and pauses on the exact card (proxy=%s)', async (proxy) => {
  const provider = model({ text: 'Done.', toolCalls: [call()] });
  const result = await run(provider, { proposalSupport: support(onBehalfContext({ proxy })) });
  const { messages, tools } = provider.chat.mock.calls[0][0];
  expect(tools.map((t) => t.name)).toContain('record_contribution_for_member');
  expect(messages[0].content).toContain('confirmed immediately');
  expect(messages[0].content).toContain("This is never for the admin's own contribution");
  expect(JSON.parse(messages.at(-1).content)).toMatchObject({ kind: 'untrusted_tool_result', data: { selected_ledger_on_behalf: onBehalfContext({ proxy }) } });
  expect(result.reply.proposal).toMatchObject({ tool: 'record_contribution_for_member', tier: 4 });
  expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
});

it.each([
  onBehalfContext({ overrides: { actor_member_id: OTHER_ID } }), onBehalfContext({ overrides: { workspace_id: OTHER_ID } }),
  onBehalfContext({ overrides: { member_role: 'member' } }), onBehalfContext({ overrides: { contributor_id: adminContext().member.id } }),
  onBehalfContext({ overrides: { contributor_is_proxy: true, proxy_managed_by: OTHER_ID } }), { ...onBehalfContext(), idempotency_key: 'PRIVATE' },
])('rejects an invalid selection before calling the model: %j', async (selection) => {
  const provider = model({ toolCalls: [call()] });
  const proposals = support();
  proposals.onBehalfSelection = selection;
  await expect(run(provider, { proposalSupport: proposals })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
  expect(proposals.create).not.toHaveBeenCalled();
});

it('rejects an offered tool with no selection', async () => {
  const provider = model({ toolCalls: [call()] });
  await expect(run(provider, { proposalSupport: { definitions: [recordContributionForMemberDefinition], create: jest.fn() } }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(provider.chat).not.toHaveBeenCalled();
});

it.each(['contributor_id', 'container_id', 'status', 'force', 'cycle_id', 'base_amount'])('rejects model control of %s', async (field) => {
  const proposals = support();
  await expect(run(model({ toolCalls: [call(onBehalfArguments({ [field]: OTHER_ID }))] }), { proposalSupport: proposals })).rejects.toBeDefined();
  expect(proposals.create).not.toHaveBeenCalled();
});

it.each([
  ['a different amount', () => card(onBehalfContext(), onBehalfArguments({ amount: '9999.00' }))],
  ['a different member', () => card(onBehalfContext({ overrides: { contributor_id: OTHER_ID === onBehalfContext().contributor_id ? adminContext().member.id : OTHER_ID } }))],
])('rejects a returned card with %s than the selection and request', async (_label, build) => {
  const proposals = support();
  proposals.create.mockResolvedValue(build());
  await expect(run(model({ toolCalls: [call()] }), { proposalSupport: proposals })).rejects.toBeDefined();
  expect(ledger.createReviewedOnBehalfEntry).not.toHaveBeenCalled();
});
