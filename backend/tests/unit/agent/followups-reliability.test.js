jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { createWorkspaceBudget, resetLocalBudget } = require('../../../src/agent/services/budget.service');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const context = (member = '22222222-2222-4222-8222-222222222222') => ({
  userId: '33333333-3333-4333-8333-333333333333', requestId: 'r',
  workspace: { id: WORKSPACE }, member: { id: member, role: 'member', workspaceId: WORKSPACE, isActive: true },
});
const down = (options = {}) => createWorkspaceBudget({
  context: context(options.member), limit: 100, period: 'day', memberShare: 0.5,
  redisFactory: () => ({ status: 'reconnecting', eval: jest.fn() }), ...options,
});

describe('U-05: usage is still bounded while Redis is down', () => {
  beforeEach(resetLocalBudget);

  it('stops a member at their share and the workspace at its limit', async () => {
    await down().reserve({ tokens: 40 });
    await expect(down().reserve({ tokens: 20 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_MEMBER_EXHAUSTED' });
    await down({ member: '44444444-4444-4444-8444-444444444444' }).reserve({ tokens: 50 });
    await expect(down({ member: '55555555-5555-4555-8555-555555555555' }).reserve({ tokens: 20 }))
      .rejects.toMatchObject({ code: 'AGENT_BUDGET_EXHAUSTED' });
  });

  it('charges real usage, and gives back a hold when the provider did no work', async () => {
    const budget = down();
    const first = await budget.reserve({ tokens: 50 });
    await budget.release({ reservation: first });
    const second = await budget.reserve({ tokens: 50 });
    await budget.settle({ reservation: second, usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 } });
    await expect(budget.reserve({ tokens: 40 })).resolves.toMatchObject({ local: true });
  });

  it('keeps the hold when usage is unknown', async () => {
    const budget = down();
    await budget.settle({ reservation: await budget.reserve({ tokens: 50 }) });
    await expect(budget.reserve({ tokens: 1 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_MEMBER_EXHAUSTED' });
  });
});

describe('U-05: the per-minute ceiling also holds while Redis is down', () => {
  beforeEach(resetLocalBudget);
  const env = process.env.AGENT_GLOBAL_TOKEN_LIMIT_PER_MINUTE;
  afterEach(() => {
    if (env === undefined) delete process.env.AGENT_GLOBAL_TOKEN_LIMIT_PER_MINUTE;
    else process.env.AGENT_GLOBAL_TOKEN_LIMIT_PER_MINUTE = env;
  });
  const limited = (clock) => down({ limit: 1000, memberShare: 1, now: () => clock.ms, globalMinuteLimit: 50 });

  it('refuses a burst, then admits again in the next minute', async () => {
    const clock = { ms: Date.UTC(2026, 11, 28, 10, 0, 5) };
    const budget = limited(clock);
    await budget.reserve({ tokens: 40 });
    await expect(budget.reserve({ tokens: 20 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_CAPACITY' });
    clock.ms += 60000;
    await expect(budget.reserve({ tokens: 20 })).resolves.toMatchObject({ local: true });
  });

  it('does not refund the minute window, matching the shared counter', async () => {
    const budget = limited({ ms: Date.UTC(2026, 11, 28, 10, 0, 5) });
    await budget.release({ reservation: await budget.reserve({ tokens: 40 }) });
    await expect(budget.reserve({ tokens: 20 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_CAPACITY' });
  });
});
