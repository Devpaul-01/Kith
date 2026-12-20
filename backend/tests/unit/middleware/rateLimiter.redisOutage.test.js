// AUTH-31: with Redis unreachable the limiters must neither hang nor block the request,
// and a slow Redis at startup must not crash the process.

jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const mockCall = jest.fn();
jest.mock('../../../src/config/redis', () => ({ getRedis: () => ({ call: mockCall }) }));

const limiterOptions = [];
jest.mock('express-rate-limit', () => jest.fn((opts) => { limiterOptions.push(opts); return () => {}; }));

describe('middleware/rateLimiter during a Redis outage', () => {
  let unhandled;
  const onUnhandled = (reason) => unhandled.push(reason);

  beforeEach(() => {
    unhandled = [];
    limiterOptions.length = 0;
    mockCall.mockReset();
    jest.resetModules();
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    jest.useRealTimers();
  });

  const load = () => { require('../../../src/middleware/rateLimiter'); return limiterOptions[0].store; };

  it('gives up on a hung store call after 1.5s instead of waiting for Redis', async () => {
    jest.useFakeTimers();
    mockCall.mockImplementation(() => new Promise(() => {})); // never answers
    const store = load();

    const result = store.increment('1.2.3.4');
    const assertion = expect(result).rejects.toMatchObject({ name: 'TimeoutError' });
    await jest.advanceTimersByTimeAsync(1500);

    await assertion;
  });

  it('does not crash when Redis answers the startup script load slowly or not at all', async () => {
    // SCRIPT LOAD takes 3s to fail: longer than the per-call bound
    mockCall.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(new Error('Connection is closed')), 3000)));
    jest.useFakeTimers();
    load();

    await jest.advanceTimersByTimeAsync(5000);
    await Promise.resolve();

    expect(unhandled).toEqual([]);
    expect(require('../../../src/utils/logger').warn).toHaveBeenCalledWith(expect.stringMatching(/could not load a Redis script/), expect.anything());
  });

  it('reloads a script that failed to load the next time the limiter is used', async () => {
    mockCall.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    const store = load();
    await new Promise((r) => setImmediate(r)); // let the two startup loads fail

    mockCall.mockResolvedValue('sha-1');
    await store.increment('1.2.3.4').catch(() => undefined);

    const scriptLoads = mockCall.mock.calls.filter((c) => c[0] === 'SCRIPT');
    expect(scriptLoads.length).toBeGreaterThan(2);
  });

  it('lets the request through when the store errors (fail open)', () => {
    mockCall.mockResolvedValue('sha');
    load();

    expect(limiterOptions.length).toBeGreaterThan(0);
    for (const opts of limiterOptions) expect(opts.passOnStoreError).toBe(true);
  });
});
