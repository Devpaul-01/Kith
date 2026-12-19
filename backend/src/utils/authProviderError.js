// src/utils/authProviderError.js
//
// Supabase Auth (GoTrue) errors carry an HTTP `status`. Only a rejection of
// the credential itself (a 4xx other than 429) means "this token/session is
// not valid". A rate limit or an outage at the provider says nothing about the
// user's session, and reporting it as 401 makes the web client sign the user
// out for no reason (it treats 401 as a dead session and anything else as
// "try again").

const { AppError, UnauthorizedError } = require('./errors');

const RATE_LIMIT_RETRY_AFTER_SECONDS = 30;

/** @returns {'rejected' | 'rate_limited' | 'unavailable'} */
function classifyAuthProviderError(error) {
  const status = error?.status;
  const name = error?.name || '';

  if (status === 429) return 'rate_limited';
  if (
    name === 'AuthRetryableFetchError' ||
    name === 'AuthUnknownError' ||
    status === 0 ||
    (typeof status === 'number' && status >= 500)
  ) {
    return 'unavailable';
  }
  return 'rejected';
}

/** Maps a provider error to the API error the caller should see. */
function toAuthProviderAppError(error, rejectedMessage) {
  switch (classifyAuthProviderError(error)) {
    case 'rate_limited': {
      const err = new AppError('The sign-in service is busy. Please try again shortly.', 429, 'RATE_LIMITED');
      err.retryAfterSeconds = RATE_LIMIT_RETRY_AFTER_SECONDS;
      return err;
    }
    case 'unavailable':
      return new AppError('The sign-in service is temporarily unavailable. Please try again.', 503, 'SERVICE_UNAVAILABLE');
    default:
      return new UnauthorizedError(rejectedMessage);
  }
}

module.exports = { classifyAuthProviderError, toAuthProviderAppError, RATE_LIMIT_RETRY_AFTER_SECONDS };
