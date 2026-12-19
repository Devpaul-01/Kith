const { classifyAuthProviderError, toAuthProviderAppError } = require('../../../src/utils/authProviderError');

describe('utils/authProviderError', () => {
  it.each([
    [{ status: 400 }, 'rejected'],
    [{ status: 401 }, 'rejected'],
    [{ status: 403 }, 'rejected'],
    [{ status: 422 }, 'rejected'],
    [{ message: 'no status at all' }, 'rejected'],
    [{ status: 429 }, 'rate_limited'],
    [{ status: 500 }, 'unavailable'],
    [{ status: 502 }, 'unavailable'],
    [{ status: 503 }, 'unavailable'],
    [{ status: 0 }, 'unavailable'],
    [{ name: 'AuthRetryableFetchError' }, 'unavailable'],
    [{ name: 'AuthUnknownError' }, 'unavailable'],
    [null, 'rejected'],
  ])('classifies %j as %s', (error, expected) => {
    expect(classifyAuthProviderError(error)).toBe(expected);
  });

  it('keeps the caller-supplied message for a rejection', () => {
    const err = toAuthProviderAppError({ status: 401 }, 'Invalid or expired token');
    expect(err).toMatchObject({ statusCode: 401, message: 'Invalid or expired token' });
  });
});
