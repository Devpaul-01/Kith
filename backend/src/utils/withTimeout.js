// src/utils/withTimeout.js
//
// Rejects if `promise` has not settled within `ms`. The original promise is
// left running (it cannot be cancelled), but nothing waits for it any more and
// a late rejection is swallowed rather than becoming an unhandled rejection.

class TimeoutError extends Error {
  constructor(label, ms) {
    super(`${label} timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { withTimeout, TimeoutError };
