// Per-member share, global ceiling, admission and usage view, on the real Lua scripts (ioredis-mock).
const RedisMock = require('ioredis-mock');
const { createWorkspaceBudget } = require('../../../src/agent/services/budget.service');
const { agentBudgetKey, agentGlobalBudgetKey } = require('../../../src/config/redis-keys');

const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const ADA = '22222222-2222-4222-8222-222222222222';
const BOLA = '55555555-5555-4555-8555-555555555555';
// The scripts read the Redis clock, so the window is always the real current UTC day.
const START = Math.floor(Date.now() / 86400000) * 86400000;
const RESET = START + 86400000;
const actor = (memberId, workspaceId = WORKSPACE_ID) => ({
  userId: `user-${memberId}`,
  member: { id: memberId, workspaceId, role: 'member', isActive: true },
  workspace: { id: workspaceId },
});
const usage = (totalTokens) => ({ promptTokens: totalTokens, completionTokens: 0, totalTokens });
const keyOf = (ticket) => agentBudgetKey(ticket.workspaceId, ticket.period, ticket.windowStartMs);

describe('per-member share, global ceiling and admission', () => {
  let redis;
  const budget = (memberId, options = {}) => createWorkspaceBudget({
    context: actor(memberId), limit: 1000, period: 'day', redisFactory: () => redis, ...options,
  });

  beforeEach(async () => {
    redis = new RedisMock();
    redis.status = 'ready';
    const evaluate = redis.eval.bind(redis);
    // ioredis-mock exposes missing HMGET fields as userdata; real Redis returns false.
    redis.eval = (script, ...args) => evaluate(`
      local original_call = redis.call
      redis.call = function(command, ...)
        if command == 'HMGET' then
          local args = {...}
          local result = {}
          for i = 2, #args do result[i - 1] = original_call('HGET', args[1], args[i]) end
          return result
        end
        return original_call(command, ...)
      end
    ` + script, ...args);
    await redis.flushall();
  });
  afterEach(async () => { await redis.quit(); });

  describe('member share', () => {
    it('stops one member at their share while the rest of the allowance stays available to others', async () => {
      const ada = budget(ADA, { memberShare: 0.5 });
      await ada.reserve({ tokens: 300 });
      await ada.reserve({ tokens: 200 });
      await expect(ada.reserve({ tokens: 1 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_MEMBER_EXHAUSTED', statusCode: 429 });
      // The workspace itself is not exhausted: another member can still work.
      await expect(budget(BOLA, { memberShare: 0.5 }).reserve({ tokens: 400 })).resolves.toMatchObject({ reservedTokens: 400 });
    });

    it('tells the member when their share resets', async () => {
      const ada = budget(ADA, { memberShare: 0.1 });
      await ada.reserve({ tokens: 100 });
      const error = await ada.reserve({ tokens: 1 }).catch((err) => err);
      expect(error.code).toBe('AGENT_BUDGET_MEMBER_EXHAUSTED');
      expect(error.resetAtMs).toBe(RESET);
    });

    it('reports a workspace that is out of tokens as exhausted, not as a member share problem', async () => {
      await budget(ADA, { memberShare: 0.5 }).reserve({ tokens: 500 });
      await budget(BOLA, { memberShare: 0.5 }).reserve({ tokens: 500 });
      await expect(budget(ADA, { memberShare: 0.5 }).reserve({ tokens: 1 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_EXHAUSTED' });
    });

    it('settles a member\'s counter to the real usage, so unused tokens return to their share', async () => {
      const ada = budget(ADA, { memberShare: 0.5 });
      const ticket = await ada.reserve({ tokens: 400 });
      await ada.settle({ reservation: ticket, usage: usage(100) });
      expect(await redis.hget(keyOf(ticket), `m:${ADA}`)).toBe('100');
      await expect(ada.reserve({ tokens: 400 })).resolves.toBeTruthy();
    });

    it('returns a released hold to the member and settles only once', async () => {
      const ada = budget(ADA, { memberShare: 0.5 });
      const ticket = await ada.reserve({ tokens: 400 });
      await ada.release({ reservation: ticket });
      await ada.release({ reservation: ticket });
      await ada.settle({ reservation: ticket, usage: usage(300) });
      expect(await redis.hget(keyOf(ticket), `m:${ADA}`)).toBe('0');
      expect(await redis.hget(keyOf(ticket), 'used')).toBe('0');
    });

    it('keeps a member\'s hold when usage is unknown, like the workspace hold', async () => {
      const ada = budget(ADA, { memberShare: 0.5 });
      const ticket = await ada.reserve({ tokens: 400 });
      await ada.settle({ reservation: ticket, usage: null });
      expect(await redis.hget(keyOf(ticket), `m:${ADA}`)).toBe('400');
    });

    it('adds every reservation of a member to one counter', async () => {
      const ada = budget(ADA, { memberShare: 0.5 });
      const first = await ada.reserve({ tokens: 250 });
      await ada.reserve({ tokens: 250 });
      expect(await redis.hget(keyOf(first), `m:${ADA}`)).toBe('500');
    });

    it('does not cap a member when the share is the whole allowance', async () => {
      await expect(budget(ADA, { memberShare: 1 }).reserve({ tokens: 1000 })).resolves.toBeTruthy();
    });

    it('rejects a request bigger than a member\'s whole share as too large', async () => {
      await expect(budget(ADA, { memberShare: 0.1 }).reserve({ tokens: 101 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_REQUEST_TOO_LARGE' });
    });

    it('never lets concurrent reservations by one member exceed their share', async () => {
      const ada = budget(ADA, { memberShare: 0.5 });
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => ada.reserve({ tokens: 100 })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
      expect(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'AGENT_BUDGET_MEMBER_EXHAUSTED')).toBe(true);
    });

    it('rejects an invalid share', () => {
      expect(() => budget(ADA, { memberShare: 0 })).toThrow();
      expect(() => budget(ADA, { memberShare: 1.5 })).toThrow();
    });
  });

  describe('global ceiling', () => {
    const globalKey = agentGlobalBudgetKey(START);

    it('refuses with a distinct capacity error once the daily ceiling is reached, and touches no workspace counter', async () => {
      const ada = budget(ADA, { globalDayLimit: 500 });
      await ada.reserve({ tokens: 400 });
      const error = await budget(BOLA, { globalDayLimit: 500 }).reserve({ tokens: 200 }).catch((err) => err);
      expect(error).toMatchObject({ code: 'AGENT_BUDGET_CAPACITY', statusCode: 503 });
      expect(error.resetAtMs).toBe(RESET);
      expect(await redis.hget(agentBudgetKey(WORKSPACE_ID, 'day', START), 'used')).toBe('400');
    });

    it('applies across workspaces, which is the point of a process-wide ceiling', async () => {
      const other = '66666666-6666-4666-8666-666666666666';
      await budget(ADA, { globalDayLimit: 500 }).reserve({ tokens: 400 });
      const second = createWorkspaceBudget({ context: actor(BOLA, other), limit: 1000, period: 'day', redisFactory: () => redis, globalDayLimit: 500 });
      await expect(second.reserve({ tokens: 200 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_CAPACITY' });
    });

    it('limits tokens admitted per minute and says to retry soon', async () => {
      const ada = budget(ADA, { globalMinuteLimit: 300 });
      await ada.reserve({ tokens: 200 });
      const error = await ada.reserve({ tokens: 200 }).catch((err) => err);
      expect(error).toMatchObject({ code: 'AGENT_BUDGET_CAPACITY' });
      expect(error.resetAtMs).toBeGreaterThan(Date.now() + 55000);
      expect(error.resetAtMs).toBeLessThanOrEqual(Date.now() + 60000);
    });

    it('gives the tokens back when the workspace itself refuses the request', async () => {
      const ada = budget(ADA, { memberShare: 0.1, globalDayLimit: 1000 });
      await ada.reserve({ tokens: 100 });
      await expect(ada.reserve({ tokens: 50 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_MEMBER_EXHAUSTED' });
      expect(await redis.hget(globalKey, 'used')).toBe('100');
    });

    it('moves the daily counter to real usage on settle and returns a released hold', async () => {
      const ada = budget(ADA, { globalDayLimit: 1000 });
      const used = await ada.reserve({ tokens: 400 });
      await ada.settle({ reservation: used, usage: usage(150) });
      expect(await redis.hget(globalKey, 'used')).toBe('150');
      const failed = await ada.reserve({ tokens: 300 });
      await ada.release({ reservation: failed });
      await ada.release({ reservation: failed });
      expect(await redis.hget(globalKey, 'used')).toBe('150');
    });

    it('does nothing when no ceiling is configured', async () => {
      await budget(ADA).reserve({ tokens: 100 });
      expect(await redis.exists(globalKey)).toBe(0);
    });

    it('lets one setting act as a kill switch', async () => {
      await expect(budget(ADA, { globalDayLimit: 1 }).reserve({ tokens: 100 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_CAPACITY' });
    });
  });

  describe('admission', () => {
    it('refuses the first reservation of a turn when too little is left to finish it', async () => {
      await budget(BOLA, { memberShare: 1 }).reserve({ tokens: 900 });
      const turn = budget(ADA, { memberShare: 1, admissionTokens: 300 });
      await expect(turn.reserve({ tokens: 50 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_EXHAUSTED' });
    });

    it('does not re-check later reservations of the same turn', async () => {
      const turn = budget(ADA, { memberShare: 1, admissionTokens: 300 });
      await turn.reserve({ tokens: 400 });
      await turn.reserve({ tokens: 400 });
      await expect(turn.reserve({ tokens: 100 })).resolves.toBeTruthy(); // 100 left, below the threshold
    });

    it('checks the member share too', async () => {
      const ada = budget(ADA, { memberShare: 0.5, admissionTokens: 200 });
      await ada.reserve({ tokens: 400 });
      const next = budget(ADA, { memberShare: 0.5, admissionTokens: 200 });
      await expect(next.reserve({ tokens: 50 })).rejects.toMatchObject({ code: 'AGENT_BUDGET_MEMBER_EXHAUSTED' });
    });

    it('never asks for more than the allowance can ever give', async () => {
      await expect(budget(ADA, { memberShare: 1, admissionTokens: 20000 }).reserve({ tokens: 10 })).resolves.toBeTruthy();
    });
  });

  describe('usage view', () => {
    it('reports workspace and own usage and, separately, every member\'s', async () => {
      await budget(ADA, { memberShare: 0.5 }).reserve({ tokens: 300 });
      await budget(BOLA, { memberShare: 0.5 }).reserve({ tokens: 100 });
      const mine = await budget(ADA, { memberShare: 0.5 }).usage();
      expect(mine.workspace).toEqual({ used: 400, limit: 1000 });
      expect(mine.member).toEqual({ used: 300, limit: 500 });
      expect(mine.members.size).toBe(0); // a member's own view never carries anyone else's counter
      expect(mine.resetAtMs).toBe(RESET);
      const everyone = await budget(ADA, { memberShare: 0.5 }).usage({ everyone: true });
      expect(everyone.workspace).toEqual({ used: 400, limit: 1000 });
      expect(everyone.member).toEqual({ used: 300, limit: 500 });
      expect([...everyone.members]).toEqual(expect.arrayContaining([[ADA, 300], [BOLA, 100]]));
    });

    it('reports an unused window as empty', async () => {
      const view = await budget(ADA).usage();
      expect(view.workspace).toEqual({ used: 0, limit: 1000 });
      expect(view.member.used).toBe(0);
      expect((await budget(ADA).usage({ everyone: true })).members.size).toBe(0);
    });

    it('returns null when Redis cannot be reached, like every other budget operation', async () => {
      const down = createWorkspaceBudget({ context: actor(ADA), limit: 1000, period: 'day', redisFactory: () => ({ status: 'end' }) });
      await expect(down.usage()).resolves.toBeNull();
    });
  });
});
