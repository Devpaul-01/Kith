// tests/unit/controllers/auth.controller.test.js
jest.mock('../../../src/services/auth.service');
jest.mock('../../../src/services/push_test.service', () => ({ sendTestPush: jest.fn() }));

const authService = require('../../../src/services/auth.service');
const ctrl = require('../../../src/controllers/auth.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

function resWithCookies() {
  const res = mockRes();
  res.cookie = jest.fn(() => res);
  res.clearCookie = jest.fn(() => res);
  return res;
}

describe('controllers/auth.controller', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('establishSession (AUTH-02)', () => {
    it('sets the httpOnly refresh cookie from the rotated token and keeps it out of the body', async () => {
      authService.refreshToken.mockResolvedValue({
        access_token: 'new-at', expires_in: 3600, token_type: 'Bearer', refresh_token: 'rotated-rt',
      });
      const req = mockReq({ body: { refresh_token: 'url-rt' } });
      const res = resWithCookies();
      const next = mockNext();

      await ctrl.establishSession(req, res, next);

      expect(authService.refreshToken).toHaveBeenCalledWith({ refresh_token: 'url-rt' });
      expect(res.cookie).toHaveBeenCalledWith('refresh_token', 'rotated-rt', expect.objectContaining({
        httpOnly: true, sameSite: 'strict', path: '/v1/auth/refresh',
      }));
      const body = JSON.stringify(res.json.mock.calls[0][0]);
      expect(body).toContain('new-at');
      expect(body).not.toContain('rotated-rt');
      expect(body).not.toContain('url-rt');
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects a missing refresh_token with a validation error and sets no cookie', async () => {
      const res = resWithCookies();
      const next = mockNext();

      await ctrl.establishSession(mockReq({ body: {} }), res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].name).toBe('ZodError');
      expect(res.cookie).not.toHaveBeenCalled();
      expect(authService.refreshToken).not.toHaveBeenCalled();
    });

    it('passes an auth-server rejection to the error handler and sets no cookie', async () => {
      const boom = new Error('Invalid or expired refresh token.');
      authService.refreshToken.mockRejectedValue(boom);
      const res = resWithCookies();
      const next = mockNext();

      await ctrl.establishSession(mockReq({ body: { refresh_token: 'bad' } }), res, next);

      expect(next).toHaveBeenCalledWith(boom);
      expect(res.cookie).not.toHaveBeenCalled();
    });
  });
});
