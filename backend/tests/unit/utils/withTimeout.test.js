const { withTimeout, TimeoutError } = require('../../../src/utils/withTimeout');

describe('utils/withTimeout', () => {
  afterEach(() => jest.useRealTimers());

  it('resolves with the value when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 100)).resolves.toBe('ok');
  });

  it('passes through a rejection from the promise itself', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 100)).rejects.toThrow('boom');
  });

  it('rejects with a TimeoutError naming the operation when the promise never settles', async () => {
    jest.useFakeTimers();
    const pending = withTimeout(new Promise(() => {}), 1500, 'redis ping');
    const assertion = expect(pending).rejects.toMatchObject({ name: 'TimeoutError', message: 'redis ping timed out after 1500ms' });

    await jest.advanceTimersByTimeAsync(1500);
    await assertion;
    expect(TimeoutError).toBeDefined();
  });

  it('does not leave a timer running after the promise settles', async () => {
    jest.useFakeTimers();
    await withTimeout(Promise.resolve(1), 5000);

    expect(jest.getTimerCount()).toBe(0);
  });

  it('swallows a late rejection of the original promise (no unhandled rejection)', async () => {
    jest.useFakeTimers();
    let rejectLate;
    const slow = new Promise((_, reject) => { rejectLate = reject; });
    const pending = withTimeout(slow, 10);
    const assertion = expect(pending).rejects.toBeInstanceOf(TimeoutError);

    await jest.advanceTimersByTimeAsync(10);
    await assertion;
    rejectLate(new Error('too late'));
    await Promise.resolve();
  });
});
