// AUTH-31: /health must answer quickly when Redis is down.

jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const mockPing = jest.fn();
jest.mock('ioredis', () => ({
  Redis: jest.fn().mockImplementation(() => ({ on: jest.fn(), ping: mockPing, quit: jest.fn() })),
}));

describe('config/redis checkConnection', () => {
  beforeEach(() => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    jest.useFakeTimers();
    jest.resetModules();
    mockPing.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('is true when Redis answers the ping', async () => {
    mockPing.mockResolvedValue('PONG');
    const { checkConnection } = require('../../../src/config/redis');

    await expect(checkConnection()).resolves.toBe(true);
  });

  it('is false, within 2s, when the ping never comes back', async () => {
    mockPing.mockReturnValue(new Promise(() => {}));
    const { checkConnection } = require('../../../src/config/redis');

    const result = checkConnection();
    await jest.advanceTimersByTimeAsync(2000);

    await expect(result).resolves.toBe(false);
  });

  it('is false when the ping rejects', async () => {
    mockPing.mockRejectedValue(new Error('ECONNREFUSED'));
    const { checkConnection } = require('../../../src/config/redis');

    await expect(checkConnection()).resolves.toBe(false);
  });
});
