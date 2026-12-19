// AUTH-21: login, forgot-password and resend-verification must not share one
// per-account counter, or a stranger can lock the owner out of login.

jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../../../src/config/redis', () => ({ getRedis: () => null }));

const captured = [];
jest.mock('express-rate-limit', () => jest.fn((opts) => {
  const mw = (req, res, next) => next();
  mw.opts = opts;
  captured.push(mw);
  return mw;
}));

const limiters = require('../../../src/middleware/rateLimiter');

const req = (email) => ({ ip: '203.0.113.9', body: { email } });

describe('per-account rate limiter keys', () => {
  it('uses a different counter key for login, forgot-password and resend for the same e-mail', () => {
    const keys = [
      limiters.accountLimiter.opts.keyGenerator(req('Owner@Example.com')),
      limiters.forgotPasswordAccountLimiter.opts.keyGenerator(req('Owner@Example.com')),
      limiters.resendAccountLimiter.opts.keyGenerator(req('Owner@Example.com')),
    ];

    expect(new Set(keys).size).toBe(3);
  });

  it('normalises the e-mail (case and whitespace) within an action', () => {
    const a = limiters.accountLimiter.opts.keyGenerator(req('  Owner@Example.com '));
    const b = limiters.accountLimiter.opts.keyGenerator(req('owner@example.com'));

    expect(a).toBe(b);
  });

  it('falls back to the client address when no e-mail was sent, still per action', () => {
    const login = limiters.accountLimiter.opts.keyGenerator({ ip: '203.0.113.9', body: {} });
    const forgot = limiters.forgotPasswordAccountLimiter.opts.keyGenerator({ ip: '203.0.113.9', body: {} });

    expect(login).not.toBe(forgot);
  });

  it('keeps login at 10 attempts per 15 minutes per account', () => {
    expect(limiters.accountLimiter.opts).toMatchObject({ max: 10, windowMs: 15 * 60 * 1000 });
  });

  // AUTH-24
  it('limits change-password attempts per signed-in user, not per address', () => {
    const { changePasswordLimiter } = limiters;

    expect(changePasswordLimiter.opts).toMatchObject({ max: 5, windowMs: 15 * 60 * 1000 });
    expect(changePasswordLimiter.opts.keyGenerator({ ip: '203.0.113.9', user: { id: 'u1' } })).toBe('u1');
    expect(changePasswordLimiter.opts.keyGenerator({ ip: '203.0.113.9', user: { id: 'u2' } })).toBe('u2');
  });
});
