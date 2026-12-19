// AUTH-31: with Redis unreachable the limiters must neither hang nor block the request.

jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const mockHungCall = jest.fn(() => new Promise(() => {}));
jest.mock('../../../src/config/redis', () => ({ getRedis: () => ({ call: mockHungCall }) }));

const storeOptions = [];
jest.mock('rate-limit-redis', () => ({
  RedisStore: jest.fn().mockImplementation((opts) => { storeOptions.push(opts); return { opts }; }),
}));

const limiterOptions = [];
jest.mock('express-rate-limit', () => jest.fn((opts) => { limiterOptions.push(opts); return () => {}; }));

describe('middleware/rateLimiter during a Redis outage', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('gives up on a hung store command after 1.5s instead of waiting for Redis', async () => {
    require('../../../src/middleware/rateLimiter');
    const { sendCommand } = storeOptions[0];

    const result = sendCommand('INCR', 'rl:auth::1.2.3.4');
    const assertion = expect(result).rejects.toMatchObject({ name: 'TimeoutError' });
    await jest.advanceTimersByTimeAsync(1500);

    await assertion;
  });

  it('lets the request through when the store errors (fail open)', () => {
    require('../../../src/middleware/rateLimiter');

    expect(limiterOptions.length).toBeGreaterThan(0);
    for (const opts of limiterOptions) expect(opts.passOnStoreError).toBe(true);
  });
});
