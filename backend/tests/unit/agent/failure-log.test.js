const { buildFailure, recordAgentFailure } = jest.requireActual('../../../src/agent/services/failure-log.service');
const { AppError } = require('../../../src/utils/errors');

const req = { workspace: { id: 'w' }, member: { id: 'm' }, user: { id: 'u' }, requestId: 'r' };
const build = (err) => buildFailure({ source: 'chat', err, req });

describe('agent failure log', () => {
  it('keeps the code, status and who, plus the underlying cause and tool', () => {
    const err = Object.assign(new AppError('Could not confirm.', 409, 'AGENT_PROPOSAL_INDETERMINATE'),
      { cause: new Error('connection reset'), agentTool: 'create_task' });
    expect(build(err)).toMatchObject({ source: 'chat', error_code: 'AGENT_PROPOSAL_INDETERMINATE', http_status: 409,
      tool: 'create_task', workspace_id: 'w', member_id: 'm', request_id: 'r',
      details: { cause: { message: 'Error: connection reset' } } });
  });
  it('removes values a database or library message might quote', () => {
    const { message } = build(new Error('Key (email)=(ada@example.com) "Wedding fund" Bearer abc.def 08031234567'));
    for (const secret of ['ada@', 'Wedding', 'abc.def', '08031234567']) expect(message).not.toContain(secret);
  });
  it('removes a quoted value however long it is', () => {
    const { message } = build(new Error(`invalid input syntax for type uuid: "Wedding fund ${'x'.repeat(300)}"`));
    expect(message).not.toContain('Wedding');
  });
  it.each([
    new AppError('bad', 400, 'VALIDATION_FAILED'), new AppError('no', 403, 'FORBIDDEN'),
    new AppError('limit', 429, 'AGENT_BUDGET_EXHAUSTED'), new AppError('stop', 499, 'AGENT_REQUEST_CANCELLED'),
    Object.assign(new Error('x'), { name: 'ZodError' }),
    // Answering a card too late, twice or out of order is the person, not a fault.
    new AppError('late', 410, 'AGENT_PROPOSAL_EXPIRED'), new AppError('done', 409, 'AGENT_PROPOSAL_DECIDED'),
    new AppError('order', 409, 'AGENT_PROPOSAL_CONFIRMATION_REQUIRED'),
  ])('skips expected refusals', (err) => { expect(build(err)).toBeNull(); });
  it('never throws, even when it cannot write', async () => {
    await expect(recordAgentFailure({ source: 'chat', err: new Error('x'), req })).resolves.toBeUndefined();
  });
});
